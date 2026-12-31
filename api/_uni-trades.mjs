/* Read-only UNI trade book. Keep the existing sender checkpoints; UNI Transfer
   intervals also discover resolver-filled maker orders. Current inventory and
   bounded historical backfill have independent, hash-verified checkpoints. */
import {PRIOR_WALLETS,FORMER_VAULT,OLD_THROUGH} from '../vault-config.mjs';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import { CFG, encodeAgg3, decodeAgg3, keccakHex, pad } from './_core.mjs';
import { UNI_CHAINS, UNI_FEE_TIERS, UNI_MULTICALL } from './_uni-config.mjs';
import {verifyUniOrders} from './_uni-orders.mjs';
import {scanUniFlows} from './_uni-flow-reader.mjs';
import {createUniTransferBatch} from './_uni-transfers.mjs';
import { createUniRpc, readCurrentUniTip, uniLogRangeError } from './_uni-reader.mjs';
import { UNI_TRADE_VERSION, SWAPS, receiptUniTrade, directRouterSwap, uniTransfers, replayUniTrades, validateUniTradeBook } from '../uni-trade-core.mjs';
import { createLiveCache, fetchJSON, requestOrigin, responseHeaders } from './_live-cache.mjs';
const WALLETS = CFG.wallets.map(w => w.address.toLowerCase()), hex = n => '0x' + n.toString(16);
const word = (value, n = 0) => { if (!/^0x[0-9a-f]+$/i.test(value || '') || value.length < 66 + n * 64) throw Error('Incomplete contract reading'); return BigInt('0x' + value.slice(2 + n * 64, 66 + n * 64)); };
const need = row => { if (!row?.ok) throw Error('Required UNI reading unavailable'); word(row.data); return row.data; };
const addr = value => '0x' + word(value).toString(16).padStart(40, '0');
const clone = value => JSON.parse(JSON.stringify(value));
const historyCovered=state=>!!state&&Number.isSafeInteger(state.transferStart)&&!!state.openingUni&&(state.transferCursor===state.head||state.recentCursor===state.head&&state.transferCursor>=state.recentStart-1);
async function multi(rpc, calls, at) {
  const result = [];
  for (let i = 0; i < calls.length; i += 60) {
    const batch = calls.slice(i, i + 60), value = await rpc('eth_call', [{ to: UNI_MULTICALL, data: encodeAgg3(batch) }, hex(at)]);
    result.push(...decodeAgg3(value, batch.length));
  }
  return result;
}
export const emptyUniTradeBook = () => ({ version: UNI_TRADE_VERSION, wallets: [...WALLETS], chains: {}, trades: [], runs: [] });
export const validUniTradeBook = file => validateUniTradeBook(file, UNI_CHAINS, WALLETS);

export async function firstWalletActivity(rpc, owner, head) {
  const count = async block => Number(BigInt(await rpc('eth_getTransactionCount', [owner, hex(block)])));
  if (await count(head) === 0) return head + 1;
  let span = 10000, lo = Math.max(0, head - span), hi = head;
  while (await count(lo) > 0) { if (lo === 0) throw Error('Wallet activity boundary unavailable'); span *= 2; lo = Math.max(0, head - span); }
  while (hi - lo > 1) { const mid = Math.floor((hi + lo) / 2); if (await count(mid) > 0) hi = mid; else lo = mid; }
  return hi;
}
export async function readUniSpot(chain, rpc, tip) {
  const candidates = chain.stables.flatMap(stable => UNI_FEE_TIERS.map(fee => ({ stable, fee })));
  const raw = await multi(rpc, candidates.map(c => ({ to: chain.factory, data: '0x1698ee82' + pad(chain.uni.address) + pad(c.stable.address) + pad(c.fee.toString(16)) })), tip.number);
  const found = candidates.map((c, i) => ({ ...c, pool: addr(need(raw[i])) })).filter(c => c.pool !== '0x' + '0'.repeat(40));
  const pools = [];
  for (const c of found) {
    const values = await multi(rpc, [{ to: c.pool, data: '0x3850c7bd' }, { to: c.pool, data: '0x0dfe1681' }, { to: c.pool, data: '0xd21220a7' },
      { to: chain.uni.address, data: '0x70a08231' + pad(c.pool) }, { to: c.stable.address, data: '0x70a08231' + pad(c.pool) }], tip.number);
    const t0 = addr(need(values[1])), t1 = addr(need(values[2]));
    if (![t0, t1].includes(chain.uni.address) || ![t0, t1].includes(c.stable.address)) throw Error('UNI quote identity mismatch');
    const ratio = (Number(word(need(values[0]))) / 2 ** 96) ** 2 * 10 ** (t0 === chain.uni.address ? 18 - c.stable.decimals : c.stable.decimals - 18),
      priceUsd = t0 === chain.uni.address ? ratio : 1 / ratio;
    if (!(priceUsd > 0) || !Number.isFinite(priceUsd)) throw Error('UNI price unavailable');
    pools.push({ priceUsd, pool: c.pool, block: tip.number, ts: tip.ts,
      tvl: Number(word(need(values[3]))) / 1e18 * priceUsd + Number(word(need(values[4]))) / 10 ** c.stable.decimals });
  }
  pools.sort((a, b) => b.tvl - a.tvl);
  if (!pools.length) throw Error('No verified UNI quote');
  const held = await multi(rpc, WALLETS.map(owner => ({ to: chain.uni.address, data: '0x70a08231' + pad(owner) })).concat({ to: chain.uni.address, data: '0x313ce567' }), tip.number);
  if (word(need(held.at(-1))) !== 18n) throw Error('UNI token decimals changed');
  return { quote: pools[0], wallets: WALLETS.map((owner, i) => ({ owner, chain: chain.key, raw: word(need(held[i])).toString(), uni: Number(word(need(held[i]))) / 1e18,
    valueUsd: Number(word(need(held[i]))) / 1e18 * pools[0].priceUsd, ts: tip.ts, block: tip.number })) };
}
export async function readUniReturnPrice(chain,rpc,block,quote){
 if(!quote?.pool)return null;
 try{const r=await multi(rpc,[{to:quote.pool,data:'0x0dfe1681'},{to:quote.pool,data:'0xd21220a7'},{to:quote.pool,data:'0x3850c7bd'}],block),a0=addr(need(r[0])),a1=addr(need(r[1])),stable=chain.stables.find(t=>[a0,a1].includes(t.address));
  if(!stable||![a0,a1].includes(chain.uni.address))return null;
  const ratio=(Number(word(need(r[2])))/2**96)**2*10**(a0===chain.uni.address?18-stable.decimals:stable.decimals-18),price=a0===chain.uni.address?ratio:1/ratio;
  return price>0&&Number.isFinite(price)?price:null;
 }catch{return null;}
}
// Deployment registries: Uniswap/sdks sdk-core addresses.ts and the
// aerodrome-finance/{contracts,slipstream} deployment tables. A reported
// factory must also confirm the exact pool at the original trade block.
const V2_FACTORY='0x8909dc15e40173ff4699343b6eb8132c65e18ec6';
const V4_MANAGER={base:'0x498581ff718922c3f8e6a244956af099b2652b2b',bnb:'0x28e2ea090877bf75740558f6bfb36a5ffee9e9df'};
const V4_POSITIONS={base:'0x7c5f5a4bbd8fd63184577525326123b519429bdc',bnb:'0x7a4a5c919ae2541aed11041a1aeee68f1287f95b'};
// sushiswap/v3-core deployments/base/UniswapV3Factory.json
const SUSHI_BASE='0xc35dadb65012ec5796536bd9864ed8773abc74c4';
const AERO='0x420dd381b31aef6683db6b902084cb0ffece40da';
const SLIPSTREAM=new Set(['0x5e7bb104d84c7cb9b682aac2f3d509f5f406809a',
  '0xade65c38cd4849adba595a4323a8c7ddfe89716a','0xf8f2eb4940cfe7d13603dddd87f123820fc061ef']);
const V4_SWAP='0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';
// A router can split a manager payout between the wallet and a fee recipient.
// Trace the actual UNI transfers in log order. Only the manager (buy) or the
// tracked wallets (sell) may supply tokens. An intermediary cannot spend its
// own inventory, leave a shortfall or rely on a later, unrelated transfer.
function settledUni(transfers,manager,buy,wallets) {
  const source=a=>buy?a===manager:wallets.includes(a);
  const destination=a=>buy?wallets.includes(a):a===manager;
  const balances=new Map(),routers=new Set();
  let received=0n;
  for (const {from,to,raw} of transfers) {
    if (!raw) continue;
    if (from===to||source(to)||destination(from)) return false;
    if (!source(from)) {
      const available=balances.get(from)??0n;
      if (raw>available) return false;
      balances.set(from,available-raw);
      routers.add(from);
    }
    if (destination(to)) received+=raw;
    else balances.set(to,(balances.get(to)??0n)+raw);
  }
  return received>0n&&[...routers].every(a=>balances.get(a)===0n);
}

// Some pools are initialized outside the NFT PositionManager. The router
// can supply the five ABI words of a PoolKey too. Trust a key only if its
// full pool ID matches the canonical manager event, never a router hint.
function transactionPoolKeys(input,ids) {
  const found=new Map();
  if (!input||input.length>131082||!/^0x[0-9a-f]+$/i.test(input)) return found;
  const data=input.slice(10).toLowerCase();
  const keyPattern=/^(0{24}[0-9a-f]{40}){2}0{58}[0-9a-f]{6}0{60}[0-7][0-9a-f]{3}0{24}[0-9a-f]{40}$/;
  let candidates=0;
  for (let offset=0;offset+320<=data.length;offset+=64) {
    const key=data.slice(offset,offset+320);
    if (!keyPattern.test(key)||key.slice(0,64)>=key.slice(64,128)||!word('0x'+key,3)) continue;
    if (++candidates>24) break;
    const id='0x'+keccakHex(key);
    if (ids.includes(id)) found.set(id,'0x'+key);
  }
  return found;
}
async function managerSwap(chain,rpc,receipt,transfers,check,tx,wallets) {
  const manager=V4_MANAGER[chain.key],uni=transfers.filter(t=>t.token===chain.uni.address);
  const legs=uni.filter(t=>t.raw&&(t.from===manager||t.to===manager));
  const delta=legs.reduce((s,t)=>s+(t.from===manager?t.raw:-t.raw),0n);
  const swaps=receipt.logs.filter(l=>l.address.toLowerCase()===manager&&l.topics?.[0]===V4_SWAP);
  check.reason='v4_invalid_swap';
  if (!delta||!swaps.length||swaps.length>32||swaps.some(l=>l.topics.length!==3||!/^0x[0-9a-f]{384}$/i.test(l.data)
    ||!/^0x[0-9a-f]{64}$/i.test(l.topics[1])||!/^0x[0-9a-f]+$/i.test(l.logIndex)||!Number.isSafeInteger(Number(l.logIndex)))
    ||new Set(swaps.map(l=>Number(l.logIndex))).size!==swaps.length) return false;
  // V4 may emit a Swap with no exchange in either currency. Check its
  // envelope and index above, but it contributes no settlement or pool proof.
  const active=[];
  for (const log of swaps) {
    const amounts=[0,1].map(i=>BigInt.asIntN(256,word(log.data,i)));
    const [a,b]=amounts;
    if (a===0n&&b===0n) continue;
    if (a*b>=0n||amounts.some(n=>BigInt.asIntN(128,n)!==n)) return false;
    active.push({id:log.topics[1].toLowerCase(),amounts});
  }
  if (!active.length) return false;
  check.reason='v4_wallet_path_mismatch';
  if (!settledUni(uni,manager,delta>0n,wallets)) return false;
  check.reason='v4_amount_mismatch';
  if (swaps.length===1&&legs.length===1) return active[0].amounts.includes(delta);

  // For split settlement, never add anonymous deltas. Bind each active swap to a
  // full pool ID. Only the UNI side of that exact pool contributes to the sum.
  const ids=[...new Set(active.map(s=>s.id))];
  check.reason='v4_pool_key_unavailable';
  if (ids.length>12) return false;
  const keys=transactionPoolKeys(tx?.input,ids);
  const missing=ids.filter(id=>!keys.has(id));
  if (missing.length) {
    const rows=await multi(rpc,missing.map(id=>({to:V4_POSITIONS[chain.key],
      data:'0x86b6be7d'+id.slice(2,52).padEnd(64,'0')})),Number(receipt.blockNumber));
    for (const [i,id] of missing.entries()) {
      const key=rows[i];
      if (!key?.ok||!/^0x[0-9a-f]{320}$/i.test(key.data)||/^0x0+$/i.test(key.data)) return false;
      if ('0x'+keccakHex(key.data)!==id) { check.reason='v4_pool_key_mismatch'; return false; }
      keys.set(id,key.data);
    }
  }
  const indices=new Map([...keys].map(([id,key])=>[id,[word(key),word(key,1)].indexOf(BigInt(chain.uni.address))]));
  check.reason='v4_amount_mismatch';
  return delta===active.reduce((sum,{id,amounts})=>sum+(amounts[indices.get(id)]??0n),0n);
}
// Historical order verification uses the pair that executed the trade.
function receiptWallets(chain,receipt,transfers) {
  return Number(receipt.blockNumber)<=OLD_THROUGH[chain.key]&&transfers.some(t=>
    t.token===chain.uni.address&&(t.from===FORMER_VAULT||t.to===FORMER_VAULT)) ? PRIOR_WALLETS : WALLETS;
}
export async function poolProof(chain, rpc, receipt, checks, tx) {
  const transfers=uniTransfers(receipt),wallets=receiptWallets(chain,receipt,transfers);
  // A proven direct swap needs no archive call. Do not mark any underlying
  // pool as verified on the strength of a router execution.
  if (tx&&directRouterSwap(chain,new Set(wallets),receipt,tx,transfers)) return [];
  const emitters=[...new Set(receipt.logs.filter(l=>SWAPS.has(l.topics?.[0])
    &&transfers.some(t=>t.token===chain.uni.address&&[t.from,t.to].includes(l.address.toLowerCase()))).map(l=>l.address.toLowerCase()))];
  const block=Number(BigInt(receipt.blockNumber)),verified=[];
  for (const pool of emitters) {
    const check={pool,reason:'pool_metadata_unavailable'};
    if (checks&&checks.length<8) checks.push(check);
    if (pool===V4_MANAGER[chain.key]) {
      if (await managerSwap(chain,rpc,receipt,transfers,check,tx,wallets)) { check.reason='verified'; verified.push(pool); }
      continue;
    }
    const r=await multi(rpc,['0xc45a0155','0x0dfe1681','0xd21220a7','0xddca3f43'].map(data=>({to:pool,data})),block);
    if (r.slice(0,3).some(v=>!v.ok)) continue;
    const factory=addr(need(r[0])),a0=addr(need(r[1])),a1=addr(need(r[2]));
    check.reason='token_mismatch';
    if (![a0,a1].includes(chain.uni.address)||a0===a1) continue;
    if (/^0x[0-9a-f]{40}$/.test(factory)) check.factory=factory;
    check.reason='unsupported_factory';
    const tokens=pad(a0)+pad(a1);
    let data;
    if (factory===chain.factory||chain.key==='base'&&factory===SUSHI_BASE) {
      check.reason='missing_fee';
      if (!r[3]?.ok||word(need(r[3]))>0xffffffn) continue;
      data='0x1698ee82'+tokens+pad(word(need(r[3])).toString(16));
    } else if (factory===V2_FACTORY) data='0xe6a43905'+tokens;
    else if (chain.key==='base'&&(SLIPSTREAM.has(factory)||factory===AERO)) {
      check.reason='missing_pool_parameter';
      const stable=factory===AERO;
      const [parameter]=await multi(rpc,[{to:pool,data:stable?'0x22be3de1':'0xd0c93a7c'}],block);
      if (!parameter.ok) continue;
      const n=word(need(parameter));
      if (stable?n>1n:n===0n||n>8388607n) continue;
      data=(stable?'0x79bc57d5':'0x28af8d0b')+tokens+pad(n.toString(16));
    } else continue;
    check.reason='pool_lookup_mismatch';
    const [found]=await multi(rpc,[{to:factory,data}],block);
    if (found.ok&&addr(need(found))===pool) { check.reason='verified'; verified.push(pool); }
  }
  return verified;
}
const priced=t=>t.verified&&Number.isFinite(t.usd)&&Number.isFinite(t.price);
function sameExecution(old,row) {
  return ['id','chain','chainId','hash','block','blockHash','index','ts','side','owner','raw','uni'].every(key=>old[key]===row[key])
    &&JSON.stringify(old.quote)===JSON.stringify(row.quote);
}
// Cash can see a fill before the independent trade collector. Use the same
// order/pool proof and exact transferred amounts, even without a saved row.
export async function tradeFromUniReceipt(chain,rpc,{receipt,tx,ts},diagnostic) {
  if (receipt?.status!=='0x1'||!/^0x[0-9a-f]{64}$/i.test(receipt.blockHash)
    ||tx?.blockHash!==receipt.blockHash||receipt.transactionHash!==tx.hash
    ||!Number.isSafeInteger(Number(receipt.blockNumber))||Number(receipt.blockNumber)!==Number(tx.blockNumber)
    ||receipt.transactionIndex==null||!Number.isSafeInteger(Number(receipt.transactionIndex))||Number(receipt.transactionIndex)<0
    ||tx.chainId!=null&&Number(tx.chainId)!==chain.id
    ||!Array.isArray(receipt.logs)||receipt.logs.some(l=>l.removed||l.blockHash!==receipt.blockHash
      ||l.transactionHash!==receipt.transactionHash||Number(l.blockNumber)!==Number(receipt.blockNumber)))
    throw Error('UNI execution receipt changed');
  const wallets=receiptWallets(chain,receipt,uniTransfers(receipt));
  const verifiedOrders=await verifyUniOrders(chain,wallets,rpc,receipt,tx);
  const verifiedPools=verifiedOrders.length?[]:await poolProof(chain,rpc,receipt,diagnostic?.pools,tx);
  return receiptUniTrade({chain,wallets,receipt,transaction:tx,ts,verifiedOrders,verifiedPools}).trade;
}
// Confirmation can add proof and previously missing cost only. All original
// execution amounts, hashes, gas, ordering and times remain immutable.
export async function confirmUniTrade(chain,rpc,saved,evidence,diagnostic) {
  if (priced(saved)) return saved;
  let {receipt,tx,ts}=evidence||{};
  if (!evidence) {
    const match=v=>v?.blockHash===saved.blockHash&&Number(v.blockNumber)===saved.block;
    [receipt,tx]=await Promise.all([
      rpc('eth_getTransactionReceipt',[saved.hash],{validate:r=>match(r)&&r.transactionHash===saved.hash&&Array.isArray(r.logs)}),
      rpc('eth_getTransactionByHash',[saved.hash],{validate:t=>match(t)&&t.hash===saved.hash}),
    ]);
    const block=await rpc('eth_getBlockByNumber',[hex(saved.block),false]);
    if (block.hash!==saved.blockHash||Number(block.number)!==saved.block) throw Error('UNI execution block changed');
    ts=Number(block.timestamp);
  }
  if (saved.chain!==chain.key||receipt?.blockHash!==saved.blockHash||receipt.transactionHash!==saved.hash
    ||Number(receipt.blockNumber)!==saved.block||ts!==saved.ts||Number(receipt.transactionIndex)!==saved.index)
    throw Error('UNI execution receipt changed');
  const trade=await tradeFromUniReceipt(chain,rpc,{receipt,tx,ts},diagnostic);
  if (!trade||!sameExecution(saved,trade)) throw Error('Recorded UNI execution changed');
  if (!priced(trade)) {
    if (diagnostic) diagnostic.reason=trade.verified?'missing_quote':'unconfirmed_swap';
    return saved;
  }
  return {...saved,verified:true,usd:trade.usd,price:trade.price,note:null,route:trade.route,orderHashes:trade.orderHashes};
}
async function retryCosts(book,chain,rpc,limit,deadline,diagnostics) {
  const pending=book.trades.filter(t=>t.chain===chain.key&&!priced(t));
  // One persistently unsupported route cannot monopolise every retry slot.
  const start=pending.length>limit?Math.floor(Date.now()/10000)*limit%pending.length:0;
  for (const trade of [...pending.slice(start),...pending.slice(0,start)].slice(0,limit)) {
    if (Date.now()>=deadline) break;
    // Scheduled logs contain only public contract identities and fixed reason
    // codes. Never persist a diagnostic as a price, or print RPC payloads.
    const diagnostic=diagnostics?{chain:chain.key,block:trade.block,pools:[]}:undefined;
    try {
      Object.assign(trade,await confirmUniTrade(chain,rpc,trade,undefined,diagnostic));
      if (!priced(trade)) diagnostics?.push(diagnostic);
    } catch (e) {
      diagnostics?.push({...diagnostic,reason:e.budgetExhausted?'budget_exhausted':
        /changed/.test(e.message)?'evidence_mismatch':'proof_unavailable'});
      if (e.budgetExhausted) break;
    }
  }
  return pending.filter(t=>!priced(t)).length;
}
export async function advanceUniTrades(input, { maxWindows = 2, rpcFactory, now = Date.now, job = false, readTransferBatch, maxTransferWindows = job ? 4000 : 0, maxRecentWindows = job ? 400 : 32 } = {}) {
  const diagnostics=job?[]:undefined;
  validUniTradeBook(input); const book = clone(input), quotes = {}, wallets = [], errors = {}, historyErrors = {}, at = Math.floor((typeof now === 'function' ? now() : now) / 1000);
  for (const chain of Object.values(UNI_CHAINS)) {
    const paced=job&&chain.key==='bnb';
    const timeoutMs=paced?720000:job?200000:22000,chainDeadline=Date.now()+timeoutMs;
    const rpc = rpcFactory ? rpcFactory(chain) : createUniRpc(chain, { timeoutMs, maxRequests: job ? 6000 : 150, minIntervalMs: chain.key === 'bnb' ? 250 : 120, rateRetries: 2 });
    try {
      const head = Number(BigInt(await rpc('eth_blockNumber', []))), block = await rpc('eth_getBlockByNumber', [hex(head), false]),
        tip = { number: head, ts: Number(BigInt(block.timestamp)), hash: block.hash };
      if (Math.abs(Math.floor((typeof now === 'function' ? now() : now) / 1000) - tip.ts) > 180) throw Error('UNI chain head is stale');
      // Retry saved fills even if their nonce and transfer cursors have passed.
      await retryCosts(book,chain,rpc,job?24:2,chainDeadline,diagnostics);
      try { const spot = await readUniSpot(chain, rpc, tip); quotes[chain.key] = spot.quote; wallets.push(...spot.wallets); } catch { errors[chain.key + '_quote'] = 'Current UNI price or wallet balance unavailable'; }
      let state = book.chains[chain.key];
      if (!state) {
        for (const owner of WALLETS) if ((await rpc('eth_getCode', [owner, hex(head)])) !== '0x') throw Error('Contract-wallet history needs a dedicated adapter');
        const first = Math.min(...await Promise.all(WALLETS.map(owner => firstWalletActivity(rpc, owner, head))));
        state = { chainId: chain.id, uni: chain.uni.address, startBlock: first, cursor: first - 1, cursorHash: first === head + 1 ? tip.hash : null, head, ts: tip.ts };
        book.chains[chain.key] = state;
      }
      if (head < state.cursor) throw Error('UNI source head is behind the saved checkpoint');
      if (state.cursorHash) {
        const checkpoint = await rpc('eth_getBlockByNumber', [hex(state.cursor), false]);
        if (checkpoint.hash !== state.cursorHash) throw Error('UNI history checkpoint changed; saved trades retained');
      }
      state.head = head; state.ts = tip.ts;
      const counts = async blockNumber => Promise.all(WALLETS.map(owner => rpc('eth_getTransactionCount', [owner, hex(blockNumber)]).then(value => {
        if (!/^0x[0-9a-f]+$/i.test(value || '') || BigInt(value) > 1000000n) throw Error('Invalid UNI wallet nonce');
        return Number(BigInt(value));
      })));
      const endCounts = await counts(head);
      let current = await counts(state.cursor);
      // A Vault replacement invalidates the retired wallet nonce. Re-read
      // both counters at the hash-checked cursor before continuing.
      if(!state.nonces)state.nonces=Object.fromEntries(WALLETS.map((owner,i)=>[owner,current[i]]));
      if (state.nonces && WALLETS.some((owner, i) => state.nonces[owner] !== current[i])) throw Error('UNI wallet checkpoint changed');
      for (let n = 0; state.cursor < head && n < maxWindows; n++) {
        if (endCounts.some((value, i) => value < current[i])) throw Error('UNI wallet nonce decreased');
        if (endCounts.every((value, i) => value === current[i])) {
          state.cursor = head; state.cursorHash = tip.hash; state.readAt = tip.ts;
          state.nonces = Object.fromEntries(WALLETS.map((owner, i) => [owner, current[i]]));
          break;
        }
        // A nonce change locates every wallet-initiated transaction, including
        // swaps on an unknown DEX. Avoid huge, often rate-limited log scans.
        const next = await Promise.all(WALLETS.map(async (owner, i) => {
          if (endCounts[i] === current[i]) return head + 1;
          let lo = state.cursor, hi = head;
          while (hi - lo > 1) {
            const mid = Math.floor((hi + lo) / 2), value = BigInt(await rpc('eth_getTransactionCount', [owner, hex(mid)]));
            if (value > BigInt(current[i])) hi = mid; else lo = mid;
          }
          return hi;
        }));
        const number = Math.min(...next), source = await rpc('eth_getBlockByNumber', [hex(number), true]);
        if (Number(BigInt(source.number)) !== number || !Array.isArray(source.transactions)) throw Error('Complete UNI transaction block unavailable');
        const expected = await counts(number), transactions = source.transactions.filter(t => WALLETS.includes(t?.from?.toLowerCase())), fresh = [];
        for (let i = 0; i < WALLETS.length; i++) {
          const nonces = transactions.filter(t => t.from.toLowerCase() === WALLETS[i]).map(t => Number(BigInt(t.nonce))).sort((a,b)=>a-b);
          if (nonces.length !== expected[i] - current[i] || nonces.some((value, k) => value !== current[i] + k)) throw Error('Incomplete UNI transaction block');
        }
        for (const transaction of transactions) {
          if (transaction.blockHash !== source.hash || Number(BigInt(transaction.blockNumber)) !== number) throw Error('UNI transaction block changed');
          const receipt = await rpc('eth_getTransactionReceipt', [transaction.hash]);
          if (!receipt || receipt.transactionHash !== transaction.hash || receipt.blockHash !== source.hash || Number(BigInt(receipt.blockNumber)) !== number || !['0x0','0x1'].includes(receipt.status)) throw Error('UNI receipt unavailable');
          if (receipt.status !== '0x1' || !uniTransfers(receipt).some(t => t.token === chain.uni.address)) continue;
          const verifiedPools = await poolProof(chain, rpc, receipt, undefined, transaction), found = receiptUniTrade({ chain, wallets: WALLETS, receipt, transaction, ts: Number(BigInt(source.timestamp)), verifiedPools });
          if (found.trade && !book.trades.some(t => t.id === found.trade.id)) fresh.push(found.trade);
        }
        const confirm = await rpc('eth_getBlockByNumber', [hex(number), false]);
        if (confirm.hash !== source.hash) throw Error('UNI transaction block changed during reading');
        book.trades.push(...fresh); state.cursor = number; state.cursorHash = source.hash; state.readAt = Number(BigInt(source.timestamp));
        current = expected; state.nonces = Object.fromEntries(WALLETS.map((owner, i) => [owner, current[i]]));
      }
      if (current.every((value,i)=>value===endCounts[i])) {
        state.cursor = head; state.cursorHash = tip.hash; state.readAt = tip.ts;
        state.nonces = Object.fromEntries(WALLETS.map((owner,i)=>[owner,current[i]]));
      }
      if ((await rpc('eth_getBlockByNumber', [hex(head), false])).hash !== tip.hash) throw Error('UNI source head changed during reading');
      state.head = head; state.ts = tip.ts;
      const flowOptions={job,deadlineMs:chainDeadline,...(job?{transferTimeoutMs:200000}:{}),provePool:poolProof,readReturnPrice:readUniReturnPrice,quote:quotes[chain.key]||book.quotes?.[chain.key],
        readBatch:readTransferBatch?filters=>readTransferBatch(chain,filters):rpcFactory?filters=>Promise.all(filters.map(f=>rpc('eth_getLogs',[f]))):undefined};
      // Current fills have their own checkpoint and budget. An archive backfill
      // must not hold live reads behind months of old empty BNB blocks.
      await scanUniFlows(book,chain,rpc,tip,{...flowOptions,recent:true,maxWindows:maxRecentWindows,windowBlocks:paced?5000:20000,
        ...(paced?{transferTimeoutMs:timeoutMs}:{})});
      // An older inventory backfill cannot occupy the rest of a scheduled
      // BNB run while the current feed is waiting to be published.
      if(maxTransferWindows>0)try{await scanUniFlows(book,chain,rpc,tip,{...flowOptions,maxWindows:historyCovered(state)?0:maxTransferWindows,
        ...(paced?{windowBlocks:5000,transferTimeoutMs:15000}:{})});}catch(error){historyErrors[chain.key]=String(error.message).slice(0,160);}
      if(historyCovered(state))delete historyErrors[chain.key];
      else if(!historyErrors[chain.key])historyErrors[chain.key]='Earlier transfer history is still syncing';

    } catch (error) { errors[chain.key] = String(error.message).slice(0, 160); }
  }
  for (const t of book.trades) if (!priced(t)) errors[t.chain+'_cost']='UNI trade cost awaiting receipt verification';
  validUniTradeBook(book);
  const complete=Object.values(UNI_CHAINS).every(c=>!!book.chains[c.key]&&(book.chains[c.key].recentCursor===book.chains[c.key].head||book.chains[c.key].transferCursor===book.chains[c.key].head)&&!errors[c.key]&&!errors[c.key+'_cost']),
    historyComplete=Object.values(UNI_CHAINS).every(c=>historyCovered(book.chains[c.key])&&!historyErrors[c.key]&&!errors[c.key]);
  const inventoryCoverage=Object.fromEntries(Object.entries(book.chains).map(([chain,state])=>{const full=historyCovered(state);return [chain,{complete:(full||state.recentCursor===state.head&&state.recentOpeningUni!==null)&&!errors[chain],fromBlock:full?state.transferStart:state.recentStart,throughBlock:full?state.head:state.recentCursor,openingUni:full?state.openingUni:state.recentOpeningUni}];}));
  return {book,quotes,wallets,errors,historyErrors,historyComplete,inventoryCoverage,complete,at,...(job?{diagnostics}:{})};
}
/* The lightweight feed only needs new verified UNI fills. It must not wait for
   wallet-wide nonce searches, price discovery or an old inventory backfill. */
export async function advanceUniTradeFeed(input,{rpcFactory,readTransferBatch,onlyChains=Object.keys(UNI_CHAINS),maxRecentWindows,budgetMs=onlyChains.length===1?14000:6500,windowSizes={},now=Date.now}={}){
 if(!Array.isArray(onlyChains)||!onlyChains.length||onlyChains.some(key=>!Object.hasOwn(UNI_CHAINS,key))||new Set(onlyChains).size!==onlyChains.length)throw Error('Choose configured UNI networks');
 validUniTradeBook(input);const book=clone(input),errors={},checked={},nextWindowSizes={},at=Math.floor(now()/1000);
 await Promise.all(onlyChains.map(key=>UNI_CHAINS[key]).map(async chain=>{
  // Live BNB reads can commit shorter consecutive ranges when a peer
  // changes its limit. Keep both the time and subrequest budgets bounded.
  const scoped=onlyChains.length===1,cap=scoped?20000:chain.key==='bnb'?25000:50000;
  let windowBlocks=Math.min(cap,windowSizes[chain.key]||(scoped?cap:5000));
  nextWindowSizes[chain.key]=windowBlocks;
  const state=book.chains[chain.key];if(!state){errors[chain.key]='The saved trade checkpoint is not available yet';return;}
  if(state.tradeCheckAt===undefined)state.tradeCheckAt=state.recentCursor===state.head&&!book.errors?.[chain.key]?state.ts:null;
  const deadline=Date.now()+budgetMs,rpc=rpcFactory?rpcFactory(chain):createUniRpc(chain,{timeoutMs:budgetMs,requestTimeoutMs:scoped?1400:800,maxRequests:120,preferHealthy:true});
  try{
   const minBlock=Math.max(state.head,state.cursor,state.recentCursor||0,state.transferCursor||0);
   const tip=await readCurrentUniTip(rpc,at,minBlock),head=tip.number;
   state.head=head;state.ts=tip.ts;
   const adaptiveWallet=scoped&&chain.key==='bnb'&&!rpcFactory&&!readTransferBatch;
   const shortTail=chain.key==='bnb'&&(windowBlocks<=5000||head-state.recentCursor<=15000||!!book.errors?.bnb);
   if(shortTail)windowBlocks=Math.min(windowBlocks,5000);
   const maxWindows=maxRecentWindows??(scoped?(chain.key==='bnb'&&!shortTail?12:6):4);
   const read=readTransferBatch?filters=>readTransferBatch(chain,filters):rpcFactory?filters=>Promise.all(filters.map(f=>rpc('eth_getLogs',[f]))):createUniTransferBatch(chain,{recentTip:tip,paceWallet:shortTail,adaptiveWallet,timeoutMs:Math.max(1,deadline-Date.now()),requestTimeoutMs:scoped?1800:900,maxRequests:400,preferHealthy:true});
   // A rejected batch must not force the next poll to attempt the same
   // oversized interval forever. Only resize log reads, never receipt proofs.
   const readBatch=async filters=>{
    try{return await read(filters);}catch(error){
     if(uniLogRangeError(error)||/HTTP (400|413)/.test(error.message))
      nextWindowSizes[chain.key]=Math.max(1,Math.floor(windowBlocks/4));
     else if(/reading limit|budget|timed out|HTTP (403|429)|rate.?limit|quota|capacity|too many requests/i.test(error.message))
      nextWindowSizes[chain.key]=Math.min(windowBlocks,shortTail?1000:5000);
     throw error;
    }
   };
   await scanUniFlows(book,chain,rpc,tip,{recent:true,verifyInventory:false,windowBlocks,maxWindows,deadlineMs:deadline,readBatch,provePool:poolProof,readReturnPrice:async()=>null});
   if(await retryCosts(book,chain,rpc,2,deadline)) errors[chain.key+'_cost']='UNI trade cost awaiting receipt verification';
   if(state.recentCursor===head){
    state.tradeCheckAt=tip.ts;checked[chain.key]=true;nextWindowSizes[chain.key]=cap;
   }else{
    nextWindowSizes[chain.key]=Math.min(cap,windowBlocks*2);
   }
  }catch(error){errors[chain.key]=String(error?.message||error).slice(0,160);}
 }));
 validUniTradeBook(book);return {book,errors,checked,nextWindowSizes,at,onlyChains,complete:onlyChains.every(key=>checked[key]===true&&!errors[key+'_cost'])};
}
export function uniTradeFeedView({book,errors={},checked={},at,onlyChains=Object.keys(UNI_CHAINS)}){
 validUniTradeBook(book);
 const coverage=Object.fromEntries(Object.values(UNI_CHAINS).map(chain=>{const s=book.chains[chain.key];
  return [chain.key,{current:checked[chain.key]===true,checkedAt:s?.tradeCheckAt??null,historyComplete:historyCovered(s)&&!book.historyErrors?.[chain.key],remainingBlocks:s?Math.max(0,s.head-(s.recentCursor??s.head)):null}];}));
 return {schemaVersion:'uni-trade-feed-v1',book:{wallets:book.wallets},...(onlyChains.length<2?{scope:onlyChains}:{}),
  trades:book.trades.map(({id,chain,side,ts,uni,usd,price,verified})=>({id,chain,side,ts,uni,usd,price,verified})).sort((a,b)=>b.ts-a.ts||a.id.localeCompare(b.id)),
  complete:Object.values(coverage).every(c=>c.current)&&book.trades.every(priced),historyComplete:Object.values(coverage).every(c=>c.historyComplete),coverage,errors,at};
}
const feedCache=createLiveCache({ttlMs:3000,complete:v=>(v.scope||Object.keys(UNI_CHAINS)).every(key=>v.coverage[key].current&&!v.errors[key]&&!v.errors[key+'_cost'])}),feedCheckpoints=new Map();
async function readBundledTrades(){
 return JSON.parse(await readFile(new URL('../uni-trades.json',import.meta.url),'utf8'));
}
// Store completed wallet intervals per network, independently of the short
// public response cache. A new ledger changes the key. A new Worker must
// still prove the saved block hash before it can confirm current coverage.
const digest=value=>createHash('sha256').update(value).digest('hex');
async function walletCheckpoint(origin,key,identity,input,edge){
 if(!key||!edge||!input.chains[key])return {input};
 const url=new Request(origin+'/api/internal/uni-wallet-v1/'+key+'/'+digest(identity));
 let book=input,window;
 try{
  const hit=await edge.match(url);
  if(hit){
   const {data,checksum}=await hit.json();
   if(checksum!==digest(JSON.stringify(data)))throw Error('Incomplete wallet cache');
   const state=input.chains[key];
   if(data.state.recentStart===state.recentStart&&data.state.recentCursor>=state.recentCursor&&
      data.state.head>=state.head&&data.state.cursorHash===state.cursorHash){
    const candidate=clone(input);
    candidate.chains[key]=data.state;
    for(const name of ['trades','flows']){
     if(data[name].some(row=>row.chain!==key))throw Error('Wrong wallet checkpoint network');
     const rows=new Map(data[name].map(row=>[row.id,row]));
     for(const row of (input[name]||[]).filter(row=>row.chain===key)){
      const cached=rows.get(row.id);
      if(!cached||JSON.stringify(cached)!==JSON.stringify(row)&&
        !(name==='trades'&&sameExecution(row,cached)&&!priced(row)&&priced(cached)))throw Error('Wallet checkpoint conflict');
     }
     candidate[name]=[...(input[name]||[]).filter(row=>row.chain!==key),...data[name]];
    }
    book=validUniTradeBook(candidate);
    if(Number.isSafeInteger(data.window)&&data.window>0&&data.window<=20000)window=data.window;
   }
  }
 }catch{/* A missing or invalid cache cannot replace the verified ledger. */}
 async function save(value,size){
  const state=value.chains[key];
  if(!state?.recentHash||state.recentCursor<book.chains[key].recentCursor)return;
  const data={state,window:size,trades:value.trades.filter(row=>row.chain===key),
   flows:(value.flows||[]).filter(row=>row.chain===key)};
  await edge.put(url,Response.json({data,checksum:digest(JSON.stringify(data))},{headers:{'cache-control':'public, max-age=86400'}}));
 }
 return {input:book,window,save,discard:()=>edge.delete(url)};
}
export async function readUniTradeFeed(origin,readSaved=readBundledTrades,{onlyChains=Object.keys(UNI_CHAINS),edge=globalThis.caches?.default}={}){
 return feedCache(origin+'|'+onlyChains.join(','),async()=>{
  const saved=validUniTradeBook(await readSaved()),identity=JSON.stringify(saved),prior=feedCheckpoints.get(origin);
  const scope=onlyChains.length===1?onlyChains[0]:null;
  const checkpoint=await walletCheckpoint(origin,scope,identity,prior?.identity===identity?prior.book:saved,edge);
  const input=checkpoint.input,windowSizes={...(prior?.identity===identity?prior.windowSizes:{})};
  if(checkpoint.window)windowSizes[scope]=checkpoint.window;
  const next=await advanceUniTradeFeed(input,{onlyChains,windowSizes}),legacy=checkpoints.get(origin);
  if(scope&&/transfer checkpoint changed/.test(next.errors[scope])){
   if(feedCheckpoints.get(origin)===prior)feedCheckpoints.delete(origin);
   try{await checkpoint.discard?.();}catch{}
   return uniTradeFeedView({...next,book:saved});
  }
  // Concurrent per-network checks update only their own verified state. A slower
  // BNB reply cannot discard the Base fills already found by another invocation.
  const latest=feedCheckpoints.get(origin),merged=latest?.identity===identity?clone(latest.book):clone(input);
  for(const key of onlyChains){
   if((next.book.chains[key]?.recentCursor??-1)>=(merged.chains[key]?.recentCursor??-1))merged.chains[key]=next.book.chains[key];
  }
  for(const field of ['trades','flows']){
   if(!next.book[field]&&!merged[field])continue;
   const rows=new Map((merged[field]||[]).map(row=>[row.id,row]));
   for(const row of (next.book[field]||[]).filter(row=>onlyChains.includes(row.chain))){
    const old=rows.get(row.id);
    if(old&&JSON.stringify(old)!==JSON.stringify(row)){
      if(field!=='trades'||!sameExecution(old,row)||priced(old)===priced(row)) throw Error('Recorded UNI execution changed');
      if(priced(old)) continue;
    }
    rows.set(row.id,row);
   }
   merged[field]=[...rows.values()];
  }
  validUniTradeBook(merged);
  feedCheckpoints.set(origin,{identity,book:merged,windowSizes:{...(latest?.identity===identity?latest.windowSizes:{}),...next.nextWindowSizes},historyComplete:Object.values(merged.chains).every(historyCovered),quotes:legacy?.quotes||saved.quotes||{},wallets:legacy?.wallets||saved.walletReadings||[]});
  if(feedCheckpoints.size>8)feedCheckpoints.delete(feedCheckpoints.keys().next().value);
  if(checkpoint.save)await checkpoint.save(merged,next.nextWindowSizes[scope]).catch(()=>{});
  return uniTradeFeedView({...next,book:merged});
 });
}
const cache = createLiveCache({ complete: v => v.complete === true && !Object.keys(v.errors).length }), checkpoints = new Map();
export async function readUniTradeView(origin,{snapshotFetch}={}) {
  const saved = validUniTradeBook(await fetchJSON(origin + '/uni-trades.json',{fetcher:snapshotFetch}));
  const identity = JSON.stringify(saved), prior = checkpoints.get(origin), input = prior?.identity === identity ? prior.book : saved;
  const next = await advanceUniTrades(input), quotes = {}, balances = new Map();
  for (const source of [saved.quotes || {}, prior?.quotes || {}, next.quotes]) for (const [key, quote] of Object.entries(source))
    if (!quotes[key] || quote.ts >= quotes[key].ts) quotes[key] = quote;
  for (const row of [...(saved.walletReadings || []), ...(prior?.wallets || []), ...next.wallets]) {
    const key = row.chain + ':' + row.owner;
    if (!balances.has(key) || row.ts >= balances.get(key).ts) balances.set(key, row);
  }
  const walletReadings = [...balances.values()];
  checkpoints.set(origin, { identity, book: next.book, quotes, wallets: walletReadings, historyComplete:next.historyComplete===true });
  if (checkpoints.size > 8) checkpoints.delete(checkpoints.keys().next().value);
  return { schemaVersion: 'uni-trade-view-v1', accountingVersion:2, ...next, quotes, wallets: walletReadings, trades: next.book.trades, flows:next.book.flows||[], summary: replayUniTrades(next.book.trades, quotes) };
}
export const readCachedUniTradeView = (origin,options) => cache(origin, () => readUniTradeView(origin,options));
/* Other readers can use the latest verified fills without starting or awaiting
   a second trade backfill. An unseen fill remains pending until this reader
   verifies it; it is never priced from the strategy's current market quote. */
export async function readAvailableUniTradeView(origin,readSaved=readBundledTrades){
 const saved=validUniTradeBook(await readSaved()),identity=JSON.stringify(saved),feed=feedCheckpoints.get(origin),prior=checkpoints.get(origin),warm=feed?.identity===identity?feed:prior?.identity===identity?prior:null,book=warm?.book||saved;
 return {book,trades:book.trades,flows:book.flows||[],quotes:warm?.quotes||saved.quotes||{},wallets:warm?.wallets||saved.walletReadings||[],historyComplete:warm?.historyComplete??saved.historyComplete===true};
}
export async function handleUniTrades(req, res, readSaved) {
  const query = req.query || Object.fromEntries(new URL(req.url || '/', 'https://local.invalid').searchParams);
  if(query.view==='history'){
   responseHeaders(res);
   if(query.chain!==undefined&&!Object.hasOwn(UNI_CHAINS,query.chain)){res.status(400).end(JSON.stringify({error:'Choose Base or BNB Chain.'}));return true;}
   try{const value=await readUniTradeFeed(requestOrigin(req),readSaved,query.chain?{onlyChains:[query.chain]}:{}),complete=query.chain?value.coverage[query.chain].current&&!value.errors[query.chain+'_cost']:value.complete;res.setHeader('cache-control',complete?'public, max-age=0, s-maxage=3, must-revalidate':'no-store');res.status(200).end(JSON.stringify(value));}
   catch{res.status(502).end(JSON.stringify({error:'New UNI trades could not be checked.'}));}
   return true;
  }
  if (query.view !== 'trades') return false;
  responseHeaders(res);
  try { const origin = requestOrigin(req), view = await readCachedUniTradeView(origin,{snapshotFetch:req.snapshotFetch}); responseHeaders(res, view.complete && !Object.keys(view.errors).length); res.status(200).end(JSON.stringify(view)); }
  catch { res.status(502).end(JSON.stringify({ error: 'UNI trades could not be refreshed.' })); }
  return true;
}
