/* Shared Request/Response adapter. Private responses are the default. */
const MAX_BODY_BYTES = 16384;
async function bodyOf(request) {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) throw Object.assign(Error(), { status: 413 });
  if (!request.body) return '';
  const reader = request.body.getReader(), chunks = [];
  let size = 0, timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => { void reader.cancel().catch(() => {}); reject(Object.assign(Error(), { status: 408 })); }, 10000);
  });
  try {
    return await Promise.race([expired, (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) { await reader.cancel(); throw Object.assign(Error(), { status: 413 }); }
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      return new TextDecoder().decode(bytes);
    })()]);
  } finally { clearTimeout(timer); reader.releaseLock(); }
}

export async function invokeNodeHandler(handler, request, { privateResponse = true, snapshotFetch } = {}) {
  const url = new URL(request.url), headers = Object.fromEntries(request.headers);
  const body = await bodyOf(request);
  let ended = false, content = '', statusCode = 200;
  const responseHeaders = new Headers();
  const req = { method: request.method, url: url.pathname + url.search, headers,
    query: Object.fromEntries(url.searchParams), body,
    ...(snapshotFetch ? { snapshotFetch } : {}),
    socket: { remoteAddress: headers['cf-connecting-ip'] || 'worker' } };
  const res = {
    get statusCode() { return statusCode; },
    set statusCode(value) { statusCode = value; },
    setHeader(name, value) {
      responseHeaders.delete(name);
      if (Array.isArray(value)) for (const part of value) responseHeaders.append(name, String(part));
      else responseHeaders.set(name, String(value));
    },
    status(value) { statusCode = value; return this; },
    end(value = '') { if (ended) throw Error('Agent response already ended'); ended = true; content = value; },
    json(value) { this.setHeader('content-type', 'application/json; charset=utf-8'); this.end(JSON.stringify(value)); return this; },
  };
  await handler(req, res);
  if (!ended) throw Error('Agent response was not completed');
  if (privateResponse) responseHeaders.set('cache-control', 'private, no-store, max-age=0');
  responseHeaders.set('x-content-type-options', 'nosniff');
  return new Response(request.method === 'HEAD' || statusCode === 204 ? null : content,
    { status: statusCode, headers: responseHeaders });
}

