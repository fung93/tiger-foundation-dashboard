import {historicalOwner,migratedVault,PRIOR_WALLETS} from './vault-config.mjs';
/* Pure UNI swap accounting. No providers, wallet access or ledger writes.
   The trade balance is buys minus sells; wallet/LP balances remain separate. */
export const UNI_TRADE_VERSION = 1;
export const ONEINCH_PROTOCOL = '0x111111125421ca6dc452d289314280a0f8842a65';
export const ONEINCH_FILLED = '0xfec331350fce78ba658e082a71da20ac9f8d798a99b3c79681c8440cbfe77e07';
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const SWAPS = new Set(['0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67',
  '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822',
  '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f']);
const LP_EVENTS = new Set(['0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f',
  '0x26f6a048ee9138f2c0ce266f322cb99228e8d619ae2bff30c67f8dcf9d2377b4',
  '0x40d0efd1a53d60ecbf40971b9daf7dc90178c3aadc7aab1765632738fa8b8f01',
  '0xf7a40077ff7a04c7e61f6f26fb13774259ddf1b6bce9ecf26a8276cdd3992683']);
const address = value => /^0x[0-9a-f]{40}$/i.test(value || '') ? value.toLowerCase() : null;
const hash = value => /^0x[0-9a-f]{64}$/i.test(value || '');
const amount = value => Number.isFinite(value) && value >= 0;
const units = raw => Number(BigInt(raw)) / 1e18;
const ordered = (a, b) => a.ts - b.ts || a.block - b.block || a.index - b.index || a.id.localeCompare(b.id);
export function uniTransfers(receipt) {
  return (receipt.logs || []).filter(l => l.topics?.[0] === TRANSFER && l.topics.length === 3).map(l => {
    if (!address(l.address) || !/^0x[0-9a-f]{64}$/i.test(l.data || '') || !l.topics.slice(1).every(hash)) throw Error('Malformed token transfer');
    return { token: l.address.toLowerCase(), from: '0x' + l.topics[1].slice(-40).toLowerCase(),
      to: '0x' + l.topics[2].slice(-40).toLowerCase(), raw: BigInt(l.data) };
  });
}
// A direct 1inch Aggregation Router V6 swap has its own execution proof,
// independent of how the executor split the trade across intermediate pools.
// ABI and address: 1inch/1inch-sdk-go constants/{abi/aggregationRouterV6.abi.json,contracts.go}.
// Only a successful call by the owner with an exact payment and an actual
// router payout qualifies. Never price from a minimum, preview or route hint.
export function directRouterSwap(chain,owned,receipt,tx,transfers) {
  const owner=address(tx.from),input=tx.input;
  if (receipt.status!=='0x1'||tx.hash!==receipt.transactionHash||!hash(tx.hash)
    ||!owned.has(owner)||address(tx.to)!==ONEINCH_PROTOCOL||!/^0x0+$/i.test(tx.value)
    ||receipt.from!=null&&address(receipt.from)!==owner||receipt.to!=null&&address(receipt.to)!==ONEINCH_PROTOCOL
    ||typeof input!=='string'||input.length<714||input.length>500000||input.length%2||!/^0x07ed2379[0-9a-f]+$/i.test(input)
    ||tx.blockHash!==receipt.blockHash||!hash(tx.blockHash)||Number(tx.blockNumber)!==Number(receipt.blockNumber)
    ||tx.chainId!=null&&Number(tx.chainId)!==chain.id
    ||receipt.logs.some(l=>l.removed||l.transactionHash!==tx.hash||l.blockHash!==receipt.blockHash||Number(l.blockNumber)!==Number(receipt.blockNumber))) return false;
  // Nine ABI head words, then the executor data length and padded payload.
  const word=i=>input.slice(10+i*64,74+i*64).toLowerCase(),number=i=>BigInt('0x'+word(i));
  const account=i=>/^0{24}/.test(word(i))?'0x'+word(i).slice(24):null;
  const source=account(1),target=account(2),sourceReceiver=account(3),receiver=account(4),amount=number(5),minimum=number(6);
  if (!account(0)||!number(0)||!sourceReceiver||!number(3)||!receiver||number(4)!==0n&&receiver!==owner
    ||!amount||!minimum||number(8)!==288n||!number(9)||(number(9)+31n)/32n>BigInt(Math.floor((input.length-650)/64))
    ||![source,target].includes(chain.uni.address)||!chain.stables.some(t=>[source,target].includes(t.address))) return false;
  const moves=transfers.filter(t=>t.raw&&(owned.has(t.from)||owned.has(t.to)));
  if (moves.length!==2) return false;
  const [paid,received]=moves;
  return paid.token===source&&paid.from===owner&&paid.to===sourceReceiver&&paid.raw===amount
    &&received.token===target&&received.from===ONEINCH_PROTOCOL&&received.to===owner&&received.raw>=minimum;
}
export function receiptUniTrade({ chain, wallets, receipt, transaction, ts, verifiedPools = [], verifiedOrders = [] }) {
  if (receipt.status !== '0x1' || !hash(receipt.transactionHash) || receipt.transactionHash !== transaction.hash
    || !Number.isSafeInteger(ts) || ts <= 0) throw Error('The UNI transaction could not be verified');
  const owned = new Set(wallets.map(w => w.toLowerCase())), transfers = uniTransfers(receipt), token = chain.uni.address;
  const orders = verifiedOrders.filter(order => owned.has(order.maker) && (owned.has(order.receiver || order.maker)||order.feeTaker===true)
    && [order.makerAsset, order.takerAsset].includes(token) && receipt.logs.some(log => log.address?.toLowerCase() === ONEINCH_PROTOCOL
      && log.topics?.[0] === ONEINCH_FILLED && log.data?.slice(0,66).toLowerCase() === order.hash));
  const paidGas = owned.has(transaction.from?.toLowerCase());
  if (!paidGas && !orders.length) return { trade: null, reason: 'not_wallet_initiated' };
  const net = address => transfers.filter(t => t.token === address).reduce((sum, t) => sum
    + (owned.has(t.to) ? t.raw : 0n) - (owned.has(t.from) ? t.raw : 0n), 0n);
  const raw = net(token);
  if (raw === 0n) return { trade: null, reason: 'internal_or_no_uni_change' };
  if (!orders.length && (receipt.logs || []).some(l => LP_EVENTS.has(l.topics?.[0]))) return { trade: null, reason: 'liquidity_or_claim' };
  const swaps = receipt.logs.filter(l => SWAPS.has(l.topics?.[0]) && transfers.some(t => t.token === token
    && (t.from === l.address.toLowerCase() || t.to === l.address.toLowerCase())));
  if (!swaps.length && !orders.length) return { trade: null, reason: 'transfer_only' };
  const side = raw > 0n ? 'buy' : 'sell', parts = [];
  for (const stable of chain.stables) {
    const delta = net(stable.address);
    if (delta !== 0n) parts.push({ symbol: stable.symbol, address: stable.address, raw: delta.toString(), decimals: stable.decimals });
  }
  const opposite = parts.length > 0 && parts.every(p => side === 'buy' ? BigInt(p.raw) < 0n : BigInt(p.raw) > 0n);
  const verified = orders.length > 0 || swaps.some(l => verifiedPools.includes(l.address.toLowerCase()))
    || directRouterSwap(chain,owned,receipt,transaction,transfers);
  const usd = verified && opposite ? parts.reduce((sum, p) => sum + Number(BigInt(p.raw) < 0n ? -BigInt(p.raw) : BigInt(p.raw)) / 10 ** p.decimals, 0) : null;
  const gasRaw = paidGas && receipt.gasUsed && receipt.effectiveGasPrice ? BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice) + BigInt(receipt.l1Fee || '0') : null;
  const owner = orders[0]?.maker || (owned.has(transaction.from?.toLowerCase()) ? transaction.from.toLowerCase()
    : transfers.find(t => t.token === token && (owned.has(t.from) || owned.has(t.to)))?.[side === 'buy' ? 'to' : 'from']);
  return { reason: null, trade: { id: chain.key + ':' + receipt.transactionHash, chain: chain.key, chainId: chain.id,
    hash: receipt.transactionHash, owner, side, route: orders.length ? '1inch_limit' : 'swap', orderHashes: orders.map(order => order.hash), gasPayer: paidGas ? 'wallet' : 'resolver', raw: (raw < 0n ? -raw : raw).toString(), uni: units(raw < 0n ? -raw : raw),
    usd, price: usd === null ? null : usd / units(raw < 0n ? -raw : raw), quote: parts, verified,
    block: Number(BigInt(receipt.blockNumber)), blockHash: receipt.blockHash, index: Number(BigInt(receipt.transactionIndex || '0')),
    ts, gasRaw: gasRaw?.toString() ?? null, gasToken: chain.key === 'bnb' ? 'BNB' : 'ETH', gas: gasRaw === null ? null : Number(gasRaw) / 1e18,
    note: !verified ? 'Swap verification pending' : !opposite ? 'Dollar cost unavailable' : null } };
}
export function replayUniTrades(trades, prices = {}) {
  const books = {}, rows = [];
  for (const trade of [...trades].sort(ordered)) {
    const b = books[trade.chain] ||= { qty: 0, cost: 0, realized: 0, realizedComplete: true };
    const priced = trade.verified && amount(trade.usd), q = trade.uni;
    let basis = null, realized = null, outside = 0;
    if (trade.side === 'buy') { b.qty += q; b.cost = b.cost !== null && priced ? b.cost + trade.usd : null; basis = priced ? trade.usd : null; }
    else {
      const inside = Math.min(q, b.qty), avg = b.qty > 0 && b.cost !== null ? b.cost / b.qty : null;
      outside = Math.max(0, q - inside);
      basis = avg === null ? null : inside * avg;
      if (priced && basis !== null && inside > 0) { realized = trade.usd * inside / q - basis; b.realized += realized; }
      else if (inside > 0) b.realizedComplete = false;
      if (outside > 1e-10) b.realizedComplete = false;
      b.qty = Math.max(0, b.qty - inside); if (b.cost !== null && basis !== null) b.cost = Math.max(0, b.cost - basis);
      if (b.qty < 1e-10) { b.qty = 0; b.cost = 0; }
    }
    rows.push({ ...trade, basis, realized, outside, balance: b.qty, avg: b.qty > 0 && b.cost !== null ? b.cost / b.qty : null });
  }
  let qty = 0, cost = 0, value = 0, realized = 0, basisComplete = true, priceComplete = true, realizedComplete = true;
  for (const [chain, b] of Object.entries(books)) {
    const px = prices[chain]?.priceUsd;
    b.value = b.qty === 0 ? 0 : px > 0 ? b.qty * px : null;
    b.unrealized = b.value !== null && b.cost !== null ? b.value - b.cost : null;
    qty += b.qty; if (b.cost === null) basisComplete = false; else cost += b.cost;
    if (b.value === null) priceComplete = false; else value += b.value;
    realized += b.realized; realizedComplete &&= b.realizedComplete;
  }
  return { qty, cost: basisComplete ? cost : null, avg: qty > 0 && basisComplete ? cost / qty : null,
    value: priceComplete ? value : null, unrealized: basisComplete && priceComplete ? value - cost : null,
    realized: realizedComplete ? realized : null, books, rows: rows.sort(ordered).reverse(),
    bought: trades.filter(t => t.side === 'buy').length, sold: trades.filter(t => t.side === 'sell').length,
    basis: 'Swap-only average-cost trade balance. Wallet and LP inventory are separate. Network fees excluded.' };
}
export function validateUniTradeBook(file, chains, wallets) {
  if (!file || file.version !== UNI_TRADE_VERSION || !Array.isArray(file.trades) || !file.chains || !Array.isArray(file.wallets)
    || file.wallets.length !== wallets.length || file.wallets.some((w, i) => w !== wallets[i]) || file.trades.length > 10000) throw Error('Invalid UNI trade ledger');
  const ids = new Set();
  for (const t of file.trades) {
    if (!chains[t.chain] || t.chainId !== chains[t.chain].id || !hash(t.hash) || t.id !== t.chain + ':' + t.hash || ids.has(t.id)
      || !(wallets.includes(t.owner)||historicalOwner(file,t.chain,t.block,t.owner)) || !['buy', 'sell'].includes(t.side) || !(t.uni > 0) || !Number.isFinite(t.uni)
      || !/^\d{1,78}$/.test(t.raw) || Math.abs(units(t.raw) - t.uni) > 1e-9 || !(t.ts > 0) || !Number.isSafeInteger(t.block)
      || t.block < 0 || !Number.isSafeInteger(t.ts) || !Number.isSafeInteger(t.index) || t.index < 0
      || !hash(t.blockHash) || typeof t.verified !== 'boolean' || !(t.usd === null || amount(t.usd)) || (!t.verified && t.usd !== null)
      || !(t.price === null && t.usd === null || t.usd !== null && amount(t.price) && Math.abs(t.price * t.uni - t.usd) <= Math.max(1e-8, t.usd * 1e-10))) throw Error('Invalid UNI trade record');
    if (t.gasRaw !== null && !/^\d{1,78}$/.test(t.gasRaw) || !(t.gas === null || amount(t.gas)) || typeof t.note !== 'string' && t.note !== null) throw Error('Invalid UNI trade metadata');
    const coverage = file.chains[t.chain];
    if (!coverage || t.block < Math.min(coverage.transferStart??coverage.startBlock,coverage.recentStart??Infinity) || t.block > Math.max(coverage.cursor,coverage.transferCursor??-1,coverage.recentCursor??-1)) throw Error('UNI fill outside saved history coverage');
    ids.add(t.id);
  }
  for (const [key, state] of Object.entries(file.chains)) {
    if (!chains[key] || state.chainId !== chains[key].id || state.uni !== chains[key].uni.address || !Number.isSafeInteger(state.cursor)
      || state.cursor < 0 || !Number.isSafeInteger(state.startBlock) || state.startBlock < 0 || !Number.isSafeInteger(state.head) || state.head < state.cursor
      || !Number.isSafeInteger(state.ts) || state.ts <= 0 || state.cursor < state.startBlock - 1
      || state.nonces && (Object.keys(state.nonces).length !== wallets.length || wallets.some(owner => !Number.isSafeInteger(state.nonces[owner]) || state.nonces[owner] < 0))
      || !(state.cursorHash === null || hash(state.cursorHash)) || (state.cursor >= state.startBlock && !state.cursorHash)) throw Error('Invalid UNI history cursor');
  }
  if(file.flows!==undefined&&!Array.isArray(file.flows))throw Error('Invalid UNI transfer ledger');
  const flowIds=new Set();
  for(const flow of file.flows||[]){const state=file.chains[flow.chain];
    if(!chains[flow.chain]||!state||!hash(flow.hash)||flow.id!==flow.chain+':'+flow.hash||flowIds.has(flow.id)||!Number.isSafeInteger(flow.block)||flow.block<Math.min(state.transferStart??state.startBlock,state.recentStart??Infinity)||flow.block>Math.max(state.transferCursor??-1,state.recentCursor??-1)
      ||!hash(flow.blockHash)||!Number.isSafeInteger(flow.ts)||flow.ts<=0||!Number.isSafeInteger(flow.index)||flow.index<0||!/^[-]?\d{1,78}$/.test(flow.raw)||BigInt(flow.raw)===0n||!Number.isFinite(flow.uni)||Math.abs(units(flow.raw)-flow.uni)>1e-9
      ||!['lp_return','trade','transfer'].includes(flow.kind)||!(flow.returnPriceUsd===null||Number.isFinite(flow.returnPriceUsd)&&flow.returnPriceUsd>0))throw Error('Invalid UNI transfer record');
    flowIds.add(flow.id);
  }
  for(const state of Object.values(file.chains))if(state.transferCursor!==undefined&&(!Number.isSafeInteger(state.transferStart)||state.transferStart<1||!Number.isSafeInteger(state.transferCursor)||state.transferCursor<state.transferStart-1||state.transferCursor>state.head
    ||state.transferCursor>=state.transferStart&&!hash(state.transferHash)||!state.openingUni||(migratedVault(file)?PRIOR_WALLETS:wallets).some(owner=>state.openingUni[owner]!=='0')))throw Error('Invalid UNI transfer checkpoint');
  for(const state of Object.values(file.chains))if(state.recentCursor!==undefined&&(!Number.isSafeInteger(state.recentStart)||state.recentStart<1||!Number.isSafeInteger(state.recentCursor)||state.recentCursor<state.recentStart-1||state.recentCursor>state.head
    ||state.recentCursor>=state.recentStart&&!hash(state.recentHash)||!(state.recentOpeningUni===null||state.recentOpeningUni&&Object.values(state.recentOpeningUni).length>0&&Object.values(state.recentOpeningUni).every(raw=>/^\d{1,78}$/.test(raw)))))throw Error('Invalid current UNI transfer checkpoint');
  for (const [key, quote] of Object.entries(file.quotes || {})) {
    if (!chains[key] || !(quote.priceUsd > 0) || !Number.isFinite(quote.priceUsd) || !address(quote.pool)
      || !Number.isSafeInteger(quote.block) || quote.block < 0 || !Number.isSafeInteger(quote.ts) || quote.ts <= 0) throw Error('Invalid saved UNI quote');
  }
  for (const balance of file.walletReadings || []) {
    if (!chains[balance.chain] || !wallets.includes(balance.owner) || !/^\d{1,78}$/.test(balance.raw) || !amount(balance.uni)
      || Math.abs(units(balance.raw) - balance.uni) > 1e-9 || !amount(balance.valueUsd)
      || !Number.isSafeInteger(balance.block) || balance.block < 0 || !Number.isSafeInteger(balance.ts) || balance.ts <= 0) throw Error('Invalid saved UNI balance');
  }
  return file;
}

