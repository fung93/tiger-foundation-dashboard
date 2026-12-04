/* Read-only JSON-RPC transport, shared by the browser and serverless readers.
   One paced queue per endpoint prevents wallet, LP and ledger reads from bursting.
   In-flight identical reads are shared; completed results are never reused as live. */
(function (root) {
  'use strict';
  function create(options) {
    options = options || {};
    var now = options.now || function () { return Date.now(); };
    var later = options.setTimeout || root.setTimeout.bind(root);
    var cancel = options.clearTimeout || root.clearTimeout.bind(root);
    var sleep = options.sleep || function (ms) { return new Promise(function (resolve) { later(resolve, ms); }); };
    var fetcher = options.fetch || function (url, init) { return root.fetch(url, init); };
    var endpoints = new Map(), pending = new Map(), logReads = new Map();
    function fault(message, retryable) {
      var error = new Error(message); error.retryable = retryable; return error;
    }
    function copy(value) {
      return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
    }
    function retryAfter(response) {
      var raw = response.headers && response.headers.get && response.headers.get('retry-after');
      if (!raw) return 0;
      var seconds = Number(raw);
      return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : Math.max(0, Date.parse(raw) - now()) || 0;
    }
    async function attempt(state, task) {
      var left = task.deadline - now();
      if (left <= 0 || task.done) throw fault('RPC request timed out', false);
      var controller = new AbortController(), timer, succeeded = false;
      task.controller = controller;
      var timeout = new Promise(function (_, reject) {
        timer = later(function () { controller.abort(); reject(fault('RPC read timed out', true)); }, Math.min(task.timeout, left));
      });
      try {
        var result = await Promise.race([timeout, (async function () {
          var response = await fetcher(task.url, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: task.method, params: task.params }), signal: controller.signal });
          if (!response.ok) {
            var status = response.status, limited = status === 429;
            var error = fault('RPC HTTP ' + status + (limited ? ' (rate limited)' : ''), limited || status === 408 || status === 425 || status >= 500);
            if (limited || status === 503) error.retryAfter = retryAfter(response);
            error.limited = limited;
            throw error;
          }
          var payload = await response.json();
          if (!payload || typeof payload !== 'object') throw fault('Invalid JSON-RPC response', true);
          if (payload.error) {
            var detail = payload.error, message = String(detail.message || 'JSON-RPC error');
            if (options.errorMessage) message = options.errorMessage(message);
            // A full log window must be narrowed, not retried unchanged as a rate limit.
            var logLimit = task.method === 'eth_getLogs' && !/rate.?limit|request.?limit|too many requests|429|quota|capacity|compute units/i.test(message)
              && /logs?.*(?:exceed|limit|too (?:many|large))|(?:query|response|result).*(?:exceed|more than|too (?:many|large)).*(?:logs?|results?|size)|block range.*(?:exceed|limit|too (?:wide|large))|limit.*(?:query|block range).*blocks/i.test(message);
            if (logLimit) { var overflow = fault(message, false); overflow.logLimit = true; throw overflow; }
            var limited = /too many|rate.?limit|429|quota/i.test(message) || detail.code === -32005;
            var error = fault(message, limited || detail.code === -32603 || /temporar|busy|timeout|timed out|unavailable/i.test(message));
            error.limited = limited; error.rpcCode = detail.code; throw error;
          }
          if (!Object.prototype.hasOwnProperty.call(payload, 'result') || payload.result === undefined)
            throw fault('JSON-RPC result is missing', true);
          return payload.result;
        })()]);
        succeeded = true; return result;
      } finally { cancel(timer); if (!succeeded) controller.abort(); task.controller = null; }
    }
    async function execute(state, task) {
      for (var index = 0; index < task.attempts; index++) {
        var wait = Math.max(0, state.next - now(), state.cooldown - now());
        if (wait >= task.deadline - now()) throw fault('RPC retry exceeds the request deadline', false);
        if (wait) await sleep(wait);
        if (task.done || now() >= task.deadline) throw fault('RPC request timed out', false);
        state.next = now() + task.pace;
        try { return await attempt(state, task); }
        catch (error) {
          if (task.done || error.retryable === false) throw error;
          var delay = error.retryAfter || Math.min(task.retryMax, task.retryBase * Math.pow(2, index));
          state.cooldown = Math.max(state.cooldown, now() + delay);
          if (index + 1 === task.attempts) throw error;
        }
      }
    }
    async function drain(state) {
      if (state.active) return;
      state.active = true;
      try {
        while (state.queue.length) {
          state.queue = state.queue.filter(function (task) { return !task.done; });
          if (!state.queue.length) break;
          var wait = Math.max(0, state.next - now(), state.cooldown - now());
          if (wait) {
            var deadline = Math.min.apply(null, state.queue.map(function (task) { return task.deadline; }));
            await sleep(Math.min(wait, Math.max(0, deadline - now())));
            continue;
          }
          state.queue.sort(function (a, b) { return a.priority - b.priority || a.order - b.order; });
          var task = state.queue.shift();
          if (task.done) continue;
          try { task.finish(null, await execute(state, task)); } catch (error) { task.finish(error); }
        }
      } finally { state.active = false; }
    }
    var order = 0;
    function request(url, method, params, overrides) {
      var config = Object.assign({}, options, overrides || {});
      var key = JSON.stringify([url, method, params]);
      if (pending.has(key)) return pending.get(key).then(copy);
      var resolve, reject;
      var promise = new Promise(function (yes, no) { resolve = yes; reject = no; });
      var task = { url: url, method: method, params: params, order: order++, done: false,
        priority: method === 'eth_getLogs' ? 1 : 0,
        deadline: now() + (config.totalTimeoutMs || 16000), timeout: config.timeoutMs || 5000,
        pace: config.paceMs === undefined ? 120 : config.paceMs,
        attempts: config.maxAttempts || 3, retryBase: config.retryBaseMs || 1000, retryMax: config.retryMaxMs || 10000 };
      task.finish = function (error, value) {
        if (task.done) return;
        task.done = true; cancel(task.expiry); pending.delete(key);
        if (error) { if (task.controller) task.controller.abort(); reject(error); } else resolve(value);
      };
      pending.set(key, promise);
      task.expiry = later(function () { task.finish(fault('RPC request timed out in the queue or network', false)); }, task.deadline - now());
      if (!endpoints.has(url)) endpoints.set(url, { queue: [], active: false, next: 0, cooldown: 0 });
      var state = endpoints.get(url); state.queue.push(task); drain(state);
      return promise.then(copy);
    }
    return function read(url, method, params, overrides) {
      if (method !== 'eth_getLogs') return request(url, method, params, overrides);
      var key = JSON.stringify([url, method, params]);
      if (logReads.has(key)) return logReads.get(key).then(copy);
      var config = Object.assign({}, options, overrides || {}), filter = copy(params && params[0]);
      var deadline = now() + (config.totalTimeoutMs || 16000), calls = 0;
      var maxCalls = Number.isSafeInteger(config.logMaxRequests) && config.logMaxRequests > 0 ? config.logMaxRequests : 128;
      var numeric = function (value) { return typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value)
        && Number.isSafeInteger(Number(value)); };
      var canSplit = filter && !filter.blockHash && numeric(filter.fromBlock) && numeric(filter.toBlock)
        && Number(filter.fromBlock) <= Number(filter.toBlock);
      async function logs(query) {
        var left = deadline - now();
        if (left <= 0) throw fault('RPC log read timed out', false);
        if (++calls > maxCalls) { var bounded = fault('RPC log read exceeded its query limit', false); bounded.logLimit = true; throw bounded; }
        var result, overflow;
        try {
          result = await request(url, method, [query], Object.assign({}, config, { totalTimeoutMs: left }));
          // Providers may return a capped array without an error. Never book that as complete.
          if (!Array.isArray(result) || result.length < 10000) return result;
          overflow = fault('RPC log response reached the 10000-result limit', false);
        } catch (error) {
          if (!error.logLimit) throw error;
          overflow = error;
        }
        if (!canSplit) throw overflow;
        var from = Number(query.fromBlock), to = Number(query.toBlock);
        if (from >= to) throw overflow;
        var middle = from + Math.floor((to - from) / 2);
        // Each child rejoins the paced queue, allowing pending live reads to go first.
        var first = await logs(Object.assign({}, query, { toBlock: '0x' + middle.toString(16) }));
        var second = await logs(Object.assign({}, query, { fromBlock: '0x' + (middle + 1).toString(16) }));
        return first.concat(second);
      }
      // A child can share an already queued raw read with a longer deadline.
      // Keep this whole scan bounded without cancelling another caller's read.
      var expiry;
      var timeout = new Promise(function (_, reject) {
        expiry = later(function () { reject(fault('RPC log read timed out', false)); }, Math.max(0, deadline - now()));
      });
      var promise = Promise.race([logs(filter), timeout]).finally(function () { cancel(expiry); logReads.delete(key); });
      logReads.set(key, promise);
      return promise.then(copy);
    };
  }
  function createPool(options) {
    options = options || {};
    var urls = Array.from(new Set(options.urls || [])), chain = BigInt(options.chainId);
    if (!urls.length || urls.some(function (url) { return !/^https:\/\//.test(url); })) throw Error('Configured HTTPS RPC peers are required');
    var read = create(options), now = options.now || function () { return Date.now(); };
    var facts = options.health || { verified: new Set(), cooldown: new Map(), failures: new Map(), preferred: 0 };
    facts.methodCooldown = facts.methodCooldown || new Map(); facts.methodFailures = facts.methodFailures || new Map();
    var verified = new Map(), cooldown = facts.cooldown, failures = facts.failures;
    var allowed = ['eth_chainId','eth_blockNumber','eth_call','eth_getBalance','eth_getLogs','eth_getBlockByNumber',
      'eth_getTransactionReceipt','eth_getTransactionByHash','eth_getCode','eth_getTransactionCount'];
    return async function (method, params, overrides) {
      if (allowed.indexOf(method) < 0) throw Error('Read-only RPC methods only');
      var config = Object.assign({ maxAttempts: 1, totalTimeoutMs: 16000 }, options, overrides || {});
      var deadline = now() + config.totalTimeoutMs, last, logRangeError;
      var ordered = urls.slice(facts.preferred).concat(urls.slice(0, facts.preferred));
      for (var url of ordered) {
        var methodKey = url + '|' + method, blockedUntil = Math.max(cooldown.get(url) || 0, facts.methodCooldown.get(methodKey) || 0);
        if (blockedUntil > now()) { if (!last || blockedUntil !== Infinity) last = facts.methodFailures.get(methodKey) || failures.get(url) || last; continue; }
        if (now() >= deadline) break;
        try {
          if (!facts.verified.has(url) && !verified.has(url)) {
            var check = read(url, 'eth_chainId', [], Object.assign({}, config, {
              maxAttempts: 1, totalTimeoutMs: Math.max(1, deadline - now())
            })).then(function (id) {
              if (BigInt(id) !== chain) throw Error('RPC chain ID does not match');
              facts.verified.add(url); return true;
            });
            verified.set(url, check);
          }
          if (!facts.verified.has(url)) await verified.get(url);
          var value = method === 'eth_chainId' ? '0x' + chain.toString(16) : await read(url, method, params,
            Object.assign({}, config, { totalTimeoutMs: Math.max(1, deadline - now()) }));
          if (config.validate && !config.validate(value)) throw Error('RPC result could not be verified');
          facts.preferred = urls.indexOf(url);
          return value;
        } catch (error) {
          if (error.budgetExhausted) throw error;
          last = error; failures.set(url, error);
          verified.delete(url);
          var text = String(error && error.message || error);
          if (method === 'eth_getLogs' && error.logLimit) logRangeError = error;
          if (/chain ID does not match/.test(text)) cooldown.set(url, Infinity);
          else if (error.limited || /429|rate.?limit|too many requests|quota|capacity/i.test(text))
            cooldown.set(url, now() + Math.max(10000, error.retryAfter || 0));
          else if (/HTTP (401|403)/.test(text)) {
            if (!facts.verified.has(url)) cooldown.set(url, now() + 60000);
            else { facts.methodCooldown.set(methodKey, now() + 60000); facts.methodFailures.set(methodKey, error); }
          } else if (error.rpcCode === -32601) {
            facts.methodCooldown.set(methodKey, now() + 60000); facts.methodFailures.set(methodKey, error);
          }
        }
      }
      throw logRangeError || last || Error('No verified RPC peer is available');
    };
  }
  root.TigerRpc = { create: create, createPool: createPool };
})(globalThis);
