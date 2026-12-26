import {encodeAgg3,decodeAgg3} from './_core.mjs';
import {completeUniLogs,batchedUniPoolLogs,poolHistoryChain,discardUniPoolLogs,UNI_SWAP_TOPIC,UNI_PROTOCOL_TOPIC,uniLogRangeError} from './_uni-pool-logs.mjs';
export {completeUniLogs,UNI_SWAP_TOPIC,UNI_PROTOCOL_TOPIC,uniLogRangeError};
import {UNI_CHAINS,UNI_FEE_TIERS,UNI_MULTICALL} from './_uni-config.mjs';
import {uniPoolLink,uniPriceFromSqrt} from '../uni-core.mjs';
import {publicReadFetch,publicReadOwner,peerHealth,rpcSources,safeRpcMessage} from './_read-context.mjs';

const hex=n=>'0x'+n.toString(16),pad=n=>String(n).replace(/^0x/,'').padStart(64,'0');
const word=(data,i=0)=>{if(!/^0x[0-9a-f]+$/i.test(data||'')||data.length<66+i*64)throw Error('Incomplete contract reading');return BigInt('0x'+data.slice(2+i*64,66+i*64));};
const addr=data=>'0x'+word(data).toString(16).padStart(64,'0').slice(-40);
const need=row=>{if(!row?.ok)throw Error('A required contract reading failed');word(row.data);return row.data;};
const S={slot:'0x3850c7bd',liquidity:'0x1a686502',spacing:'0xd0c93a7c',factory:'0xc45a0155',token0:'0x0dfe1681',token1:'0xd21220a7',fee:'0xddca3f43',g0:'0xf3058399',g1:'0x46141319',balance:'0x70a08231',decimals:'0x313ce567'};
const unavailableMethod=error=>error?.rpcCode===-32601||/method.*(?:not supported|disabled|not available|not found|does not exist)|unsupported method/i.test(String(error?.message||''));

function validBlock(row, tag) {
  if (!/^0x[0-9a-f]+$/i.test(row?.number) || !/^0x[0-9a-f]+$/i.test(row?.timestamp) || !/^0x[0-9a-f]{64}$/i.test(row?.hash)) return false;
  const number = Number(row.number), ts = Number(row.timestamp);
  return Number.isSafeInteger(number) && Number.isSafeInteger(ts) && ts > 0 && (tag === 'latest' ? number > 0 : number === Number(tag));
}

const livePeers=new Map();
export function createUniRpc(chain,{fetcher=publicReadFetch,timeoutMs=14000,maxRequests=64,nowMs=()=>Date.now(),minIntervalMs=0,rateRetries=0,retryDelayMs=250,requestTimeoutMs=3500,preferHealthy=false,rotate=false,individualTopics=false,poolLogCache}={}){
  const urls=rpcSources(chain.key,chain.rpcs),deadline=nowMs()+timeoutMs,disabled=new Map(),peerKey=chain.id+':'+urls.join(','),prior=preferHealthy&&livePeers.get(peerKey);
  const facts=(fetcher===publicReadFetch&&peerHealth('uni:'+peerKey))||{verified:new Set(),cooldown:new Map(),failures:new Map(),methodCooldown:new Map(),methodFailures:new Map(),preferred:0},verified=facts.verified;
  let used=0,preferred=prior&&urls.includes(prior.url)?urls.indexOf(prior.url):facts.preferred,nextSend=0;
  if(rotate)preferred=(preferred+1)%urls.length;
  async function post(url,payload){
    const slot=Math.max(nowMs(),nextSend);nextSend=slot+minIntervalMs;
    if(slot>nowMs())await new Promise(resolve=>setTimeout(resolve,slot-nowMs()));
    if(++used>maxRequests||nowMs()>=deadline)throw Error('Pool reading limit reached');
    const controller=new AbortController();let timer;
    const expired=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('Pool source timed out'));},Math.max(1,Math.min(requestTimeoutMs,deadline-nowMs())));});
    try{return await Promise.race([(async()=>{const r=await fetcher(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),redirect:'manual',signal:controller.signal});
      if(!r.ok){
        const error=Error('Pool source HTTP '+r.status);
        if(r.status===429){
          const value=r.headers?.get('retry-after');
          const delay=/^\d+$/.test(value)?Number(value)*1000:Date.parse(value)-nowMs();
          if(Number.isFinite(delay)&&delay>0)error.retryAfterMs=delay;
        }
        throw error;
      }
      return r.json();})(),expired]);}finally{clearTimeout(timer);}
  }
  async function sendOnce(url,method,params){
    const j=await post(url,{jsonrpc:'2.0',id:1,method,params});
    if(j.error)throw Object.assign(Error(safeRpcMessage(j.error.message)),{rpcCode:j.error.code});
    if(!Object.hasOwn(j,'result'))throw Error('Missing RPC result');
    return j.result;
  }
  async function send(url,method,params){
    for(let attempt=0;;attempt++)try{return await sendOnce(url,method,params);}catch(error){
      if(attempt>=rateRetries||!/429|rate limit|too many requests|compute units|per second capacity/i.test(error.message)||nowMs()+retryDelayMs>=deadline)throw error;
      if(error.retryAfterMs>retryDelayMs)throw error;
      await new Promise(resolve=>setTimeout(resolve,retryDelayMs));
    }
  }
  const rpc=async(method,params,{validate}={})=>{
    if(!['eth_chainId','eth_blockNumber','eth_getBlockByNumber','eth_getLogs','eth_call','eth_getCode','eth_getTransactionCount','eth_getTransactionReceipt','eth_getTransactionByHash'].includes(method))throw Error('Read-only RPC methods only');
    let last,rangeError;
    for(let n=0;n<urls.length;n++){
      const index=(preferred+n)%urls.length,url=urls[index];
      const methodKey=url+'|'+method;
      if(Math.max(facts.cooldown.get(url)||0,facts.methodCooldown.get(methodKey)||0)>nowMs()){last=facts.methodFailures.get(methodKey)||facts.failures.get(url)||last;continue;}
      if(disabled.get(url)?.has(method))continue;
      try{if(!verified.has(url)){if(Number(BigInt(await send(url,'eth_chainId',[])))!==chain.id)throw Error('RPC chain does not match');verified.add(url);}
        const value=await send(url,method,params);
        if(method==='eth_getBlockByNumber'&&!validBlock(value,params[0]))throw Error('Incomplete block reading from this provider');
        if(method==='eth_blockNumber'&&(!/^0x[0-9a-f]+$/i.test(value||'')||BigInt(value)<=0n))throw Error('Incomplete block number from this provider');
        if(method==='eth_getLogs'&&!Array.isArray(value))throw Error('Incomplete log reading from this provider');
        if(method==='eth_getTransactionReceipt'&&(!value||value.transactionHash!==params[0]||!Array.isArray(value.logs)))throw Error('Incomplete receipt from this provider');
        if(method==='eth_getTransactionByHash'&&(!value||value.hash!==params[0]))throw Error('Incomplete transaction from this provider');
        if(validate&&!validate(value))throw Error('Incomplete contract readings from this provider');preferred=index;
        facts.preferred=index;if(preferHealthy){livePeers.set(peerKey,{url});if(livePeers.size>32)livePeers.delete(livePeers.keys().next().value);}return value;
      }catch(e){if(e?.budgetExhausted)throw e;last=e;facts.failures.set(url,e);
        if(/chain does not match/.test(e.message))facts.cooldown.set(url,Infinity);
        else if(/HTTP (401|403)/.test(e.message)){
          if(!verified.has(url))facts.cooldown.set(url,nowMs()+60000);
          else{facts.methodCooldown.set(methodKey,nowMs()+60000);facts.methodFailures.set(methodKey,e);}
        }
        else if(/429|rate.?limit|too many requests|quota|capacity/i.test(e.message))facts.cooldown.set(url,nowMs()+Math.max(10000,e.retryAfterMs||0));
        else if(preferHealthy&&/timed out|timeout|HTTP 5\d\d/i.test(e.message))facts.cooldown.set(url,nowMs()+3000);
        if(method==='eth_getLogs'&&uniLogRangeError(e))rangeError=e;
        if(unavailableMethod(e)){if(!disabled.has(url))disabled.set(url,new Set());disabled.get(url).add(method);}}
    }
    // Preserve an actionable range error even if a later peer disables logs.
    // The caller can then split the query instead of discarding a whole day.
    throw rangeError||last||Error('Pool source unavailable');
  };
  // Direct and batched log reads share the ordinary RPC cooldown, so
  // falling back to another format cannot immediately hit a denied peer.
  async function sendLogs(url,payload){
    const key=url+'|eth_getLogs';
    if((facts.cooldown.get(url)||0)>nowMs())throw facts.failures.get(url)||Error('Pool rate limit');
    if((facts.methodCooldown.get(key)||0)>nowMs())throw facts.methodFailures.get(key)||Error('Pool rate limit');
    try{
      const body=await post(url,payload);
      const err=(Array.isArray(body)?body.find(r=>r?.error)?.error:body?.error);
      if(err&&/429|rate.?limit|too many requests|quota|capacity/i.test(err.message))throw Error(safeRpcMessage(err.message));
      return body;
    }catch(error){
      if(/HTTP (401|403|429)|rate.?limit|too many requests|quota|capacity/i.test(error.message)){
        const wait=/HTTP (401|403)/.test(error.message)?60000:Math.max(10000,error.retryAfterMs||0);
        facts.methodCooldown.set(key,nowMs()+wait);
        facts.methodFailures.set(key,error);
      }
      throw error;
    }
  }
  rpc.poolLogs=(addresses,from,tip)=>batchedUniPoolLogs(chain,rpc,addresses,from,tip,
    {send:poolLogCache?sendLogs:post,deadline,now:nowMs,individualTopics,resume:!!publicReadOwner(),cache:poolLogCache,adaptive:!!poolLogCache});
  return rpc;
}
async function multi(rpc,calls,block){
  const out=[];for(let i=0;i<calls.length;i+=64){const batch=calls.slice(i,i+64);let best=null,score=-1;
    const validate=value=>{const rows=decodeAgg3(value,batch.length),good=rows.filter(r=>r.ok&&r.data.length>=66).length;if(good>score){score=good;best=rows;}return good===batch.length;};
    try{const value=await rpc('eth_call',[{to:UNI_MULTICALL,data:encodeAgg3(batch)},hex(block)],{validate});validate(value);}catch(e){if(!best)throw e;}
    if(!best)throw Error('Incomplete batch reading');out.push(...best);}return out;
}
export async function uniReadingClock(rpc,{pinnedTip}={}){
  const head=pinnedTip?.number??Number(BigInt(await rpc('eth_blockNumber',[]))),blocks=new Map(pinnedTip?[[head,pinnedTip]]:[]);
  async function block(n){if(!blocks.has(n)){const row=await rpc('eth_getBlockByNumber',[hex(n),false]);if(!row||!row.timestamp||Number(BigInt(row.number))!==n||!/^0x[0-9a-f]{64}$/i.test(row.hash||''))throw Error('Unverified block');blocks.set(n,{number:n,ts:Number(BigInt(row.timestamp)),hash:row.hash});}return blocks.get(n);}
  const tip=await block(head);
  async function before(ts){
    const prior=await block(Math.max(0,head-4096)),spacing=(tip.ts-prior.ts)/(head-prior.number);
    if(!(spacing>0))throw Error('Unverified chain clock');
    const guess=Math.max(0,head-Math.ceil((tip.ts-ts)/spacing));let span=4096,lo=Math.max(0,guess-span),hi=Math.min(head,guess+span);
    while((await block(lo)).ts>ts&&lo>0){span*=2;lo=Math.max(0,guess-span);}
    while((await block(hi)).ts<=ts&&hi<head){span*=2;hi=Math.min(head,guess+span);}
    if((await block(lo)).ts>ts)throw Error('No full fee-history interval');
    // Interpolation saves header requests on fast chains. Prove the exact
    // boundary with adjacent blocks even when many have the same timestamp.
    if((await block(hi)).ts<=ts)return block(hi);
    for(let attempt=0;hi-lo>1;attempt++){
      const left=await block(lo),right=await block(hi);
      const fraction=attempt<4?(ts+1-left.ts)/(right.ts-left.ts):.5;
      const mid=Math.max(lo+1,Math.min(hi-1,lo+Math.round((hi-lo)*fraction)));
      if((await block(mid)).ts<=ts)lo=mid;else hi=mid;
    }
    return block(lo);
  }
  return {tip,block,before};
}
export function uniObservedTrading(logs,pool,fromBlock,toBlock,initialProtocol){
  let protocol=initialProtocol,volume=0,fees=0,priorTick=null,covered=0,total=0;const seen=new Set(),perL=[0,0];
  const sorted=[...logs].sort((a,b)=>Number(BigInt(a.blockNumber)-BigInt(b.blockNumber))||Number(BigInt(a.logIndex)-BigInt(b.logIndex)));
  for(const log of sorted){
    const block=Number(BigInt(log.blockNumber)),key=log.transactionHash+':'+log.logIndex;
    if(log.address?.toLowerCase()!==pool.pool||log.removed||block<fromBlock||block>toBlock||!/^0x[0-9a-f]{64}$/i.test(log.transactionHash||'')||seen.has(key))throw Error('Unverified pool log interval');seen.add(key);
    // IUniswapV3PoolEvents: old0, old1, new0, new1 (not interleaved).
    if(log.topics?.[0]===UNI_PROTOCOL_TOPIC){const p=[0,1,2,3].map(i=>Number(word(log.data,i)));if(p.some(n=>n!==0&&(n<4||n>10)))throw Error('Invalid protocol fee');if(p[0]+16*p[1]!==protocol)throw Error('Incomplete fee protocol history');protocol=p[2]+16*p[3];continue;}
    if(log.topics?.[0]!==UNI_SWAP_TOPIC)throw Error('Unexpected pool event');
    const amounts=[0,1].map(i=>BigInt.asIntN(256,word(log.data,i))),side=amounts[0]>0n?0:1;
    if(amounts[side]<=0n||amounts[1-side]>=0n)throw Error('Unverified swap input');
    const token=pool['token'+side],input=Number(amounts[side])/10**token.decimals*token.usd,divisor=side===0?protocol%16:protocol>>4;
    volume+=input;fees+=input*pool.fee/1e6*(divisor?1-1/divisor:1);
    const tick=Number(BigInt.asIntN(256,word(log.data,4))),L=word(log.data,3);if(!Number.isInteger(tick)||Math.abs(tick)>887272||L>=2n**128n)throw Error('Unverified swap liquidity');total++;
    // Within one usable-tick interval no initialized liquidity boundary can be
    // crossed. Ignore the first swap and all crossings rather than guessing
    // their per-step liquidity. Integer rounding keeps the sampled fee a lower bound.
    if(priorTick!==null&&L>0n&&Math.floor(priorTick/pool.tickSpacing)===Math.floor(tick/pool.tickSpacing)){
      const gross=amounts[side]*BigInt(pool.fee)/1000000n,lp=divisor?gross*BigInt(divisor-1)/BigInt(divisor):gross;
      perL[side]+=Number(lp)/Number(L)/10**token.decimals;covered++;
    }
    priorTick=tick;
  }
  if(![volume,fees,...perL].every(Number.isFinite))throw Error('Invalid pool totals');return {volumeUsd:volume,feesUsd:fees,feeProtocol:protocol,perL,coveredSwaps:covered,totalSwaps:total};
}
export function uniInitialProtocol(logs,pool,from,to){
  let protocol=pool.feeProtocol;
  const changes=logs.filter(l=>l.topics?.[0]===UNI_PROTOCOL_TOPIC).sort((a,b)=>Number(BigInt(b.blockNumber)-BigInt(a.blockNumber))||Number(BigInt(b.logIndex)-BigInt(a.logIndex)));
  for(const l of changes){const block=Number(BigInt(l.blockNumber));if(l.address?.toLowerCase()!==pool.pool||l.removed||block<from||block>to)throw Error('Unverified fee protocol interval');
    const p=[0,1,2,3].map(i=>Number(word(l.data,i)));if(p.some(n=>n!==0&&(n<4||n>10))||p[2]+16*p[3]!==protocol)throw Error('Incomplete fee protocol history');protocol=p[0]+16*p[1];}
  return protocol;
}
export function uniFailureReason(error){const message=String(error?.message||'');return /budget|reading limit/i.test(message)?'budget_exhausted':/chain.*match/i.test(message)?'chain_mismatch':/behind/i.test(message)?'stale_chain':/timeout|timed out|abort/i.test(message)?'timeout':/429|rate limit/i.test(message)?'rate_limited':uniLogRangeError(error)?'log_range_limit':unavailableMethod(error)?'method_unavailable':/archive|historical|missing trie/i.test(message)?'archive_unavailable':/contract|multicall|batch/i.test(message)?'contract_read_failed':/HTTP (\d{3})/.test(message)?'source_http_'+message.match(/HTTP (\d{3})/)[1]:'source_unavailable';}
export async function readCurrentUniTip(rpc, now, minBlock=0) {
  const fresh = row => validBlock(row, 'latest') && Number(row.number)>=minBlock && Math.abs(now - Number(row.timestamp)) <= 180;
  const row = await rpc('eth_getBlockByNumber', ['latest', false], {validate: fresh});
  if (!fresh(row)) throw Error('Current UNI block is missing or behind');
  return {number:Number(row.number), ts:Number(row.timestamp), hash:row.hash};
}
export async function readUniChain(chain,{rpc,historyRpc,archiveRpc,now=Math.floor(Date.now()/1000),savedPools=[],currentTimeoutMs=14000,historyTimeoutMs=34000,archiveTimeoutMs=8000,maxHistoryRequests=140,poolLogCache,currentOnly=false}={}){
  const supplied=rpc;rpc=rpc||createUniRpc(chain,{timeoutMs:currentTimeoutMs,...(currentOnly?{requestTimeoutMs:1000,preferHealthy:true}:{})});
  const tip=currentOnly?await readCurrentUniTip(rpc,now):(await uniReadingClock(rpc)).tip;if(Math.abs(now-tip.ts)>180)throw Error('The chain reading is behind; keeping the previous figures');
  const candidates=chain.stables.flatMap(stable=>UNI_FEE_TIERS.map(fee=>({stable,fee}))),calls=candidates.map(c=>({to:chain.factory,data:'0x1698ee82'+pad(chain.uni.address)+pad(c.stable.address)+pad(c.fee.toString(16))}));
  const discovered=await multi(rpc,calls,tip.number),catalog=[],notes=[];
  for(let i=0;i<candidates.length;i++){try{const pool=addr(need(discovered[i]));if(pool!=='0x'+'0'.repeat(40))catalog.push({...candidates[i],pool});}catch{notes.push('Some fee tiers could not be checked.');}}
  if(notes.length&&catalog.length===0)throw Error('Pool discovery is incomplete');
  if(new Set(catalog.map(p=>p.pool)).size!==catalog.length)throw Error('Conflicting pool discovery');
  if(!catalog.length)return {key:chain.key,name:chain.name,status:'fresh',at:tip.ts,block:tip.number,pools:[],notes,quoteComplete:notes.length===0};
  const usedTokens=[chain.uni,...new Map(catalog.map(c=>[c.stable.address,c.stable])).values()];
  const selectors=[S.slot,S.liquidity,S.spacing,S.factory,S.token0,S.token1,S.fee,...(currentOnly?[]:[S.g0,S.g1])],width=selectors.length+2;
  const stateCalls=catalog.flatMap(c=>selectors.map(data=>({to:c.pool,data})).concat(
    [{to:chain.uni.address,data:S.balance+pad(c.pool)},{to:c.stable.address,data:S.balance+pad(c.pool)}]));
  const identityCalls=usedTokens.map(token=>({to:token.address,data:S.decimals}));
  const readings=await multi(rpc,[...identityCalls,...stateCalls],tip.number);
  for(let i=0;i<usedTokens.length;i++)if(Number(word(need(readings[i])))!==usedTokens[i].decimals)throw Error('Token identity/decimals could not be verified');
  const state=readings.slice(usedTokens.length),pools=[];
  for(let i=0;i<catalog.length;i++){const c=catalog[i];try{
    const raw=state.slice(i*width,i*width+width),r=raw.map((v,k)=>!currentOnly&&(k===7||k===8)?v?.data:need(v)),tokens=[chain.uni,c.stable].sort((a,b)=>a.address.localeCompare(b.address));
    if(addr(r[3])!==chain.factory||addr(r[4])!==tokens[0].address||addr(r[5])!==tokens[1].address||Number(word(r[6]))!==c.fee)throw Error('Pool identity does not match Uniswap');
    const baseIndex=tokens[0].address===chain.uni.address?0:1,slot=r[0],sqrtRaw=word(slot),tick=Number(BigInt.asIntN(256,word(slot,1))),spacing=Number(word(r[2]));
    if(!(sqrtRaw>0n)||!(spacing>0)||!Number.isInteger(tick)||Math.abs(tick)>887272)continue;
    const pool={id:chain.key+':'+c.pool,pool:c.pool,chain:chain.key,chainName:chain.name,chainId:chain.id,protocol:'Uniswap v3',fee:c.fee,stable:c.stable.symbol,
      baseIndex,token0:{...tokens[0]},token1:{...tokens[1]},sqrtPriceX96:sqrtRaw.toString(),sqrtPrice:Number(sqrtRaw)/2**96,tick,tickSpacing:spacing,
      activeLiquidity:Number(word(r[1])),feeProtocol:Number(word(slot,5)),at:tip.ts,block:tip.number,blockHash:tip.hash,status:'fresh',
      feeWindow:null,volume24hUsd:null,fees24hUsd:null,apr:null,link:uniPoolLink(chain.key,c.pool)};
    pool.price=uniPriceFromSqrt(sqrtRaw,pool);if(!(pool.price>0)||!Number.isFinite(pool.price))throw Error('Invalid UNI price');
    pool['token'+baseIndex].usd=pool.price;pool['token'+(1-baseIndex)].usd=1;
    pool.tvlUsd=Number(word(r[width-2]))/1e18*pool.price+Number(word(r[width-1]))/10**c.stable.decimals;
    try{pool._growth=currentOnly?null:[word(need(raw[7])),word(need(raw[8]))];}catch{pool._growth=null;}
    if(pool.tvlUsd>=1)pools.push(pool);
  }catch{notes.push('A pool reading is unavailable; it was not treated as empty.');}}
  if(!pools.length&&notes.some(n=>n.startsWith('A pool reading')))throw Error('Required pool contract readings are unavailable');
  // Confirm current price/balances before starting expensive history. History
  // has its own RPC budget and can no longer erase a valid current TVL reading.
  const final=await rpc('eth_getBlockByNumber',[hex(tip.number),false]);if(final?.hash!==tip.hash)throw Error('Chain block changed during the reading');
  const quoteComplete=notes.length===0;
  if(currentOnly){
    for(const p of pools){retainUniFeeHistory(p,savedPools);delete p._growth;}
    return {key:chain.key,name:chain.name,status:notes.length||pools.some(p=>p.status!=='fresh')?'partial':'fresh',quoteComplete,at:tip.ts,block:tip.number,pools,notes};
  }
  const history=historyRpc||supplied||createUniRpc(poolHistoryChain(chain),{timeoutMs:historyTimeoutMs,maxRequests:maxHistoryRequests,poolLogCache,
    ...(chain.key==='bnb'&&historyTimeoutMs>=90000?{minIntervalMs:150,rateRetries:1,retryDelayMs:700,individualTopics:true}:{})});
  let start,historyClock,remainingPoolBlocks,historyReason=null;
  try{
    historyClock=await uniReadingClock(history,{pinnedTip:tip});start=await historyClock.before(tip.ts-86400);const seconds=tip.ts-start.ts;
    if(seconds<82800||seconds>90000)throw Error('The fee window is not a complete day');
    // Archives and logs must not consume each other's time/request allowance.
    // Run independent reads in parallel; a slow archive cannot starve fee totals.
    const archive=archiveRpc||supplied||createUniRpc(poolHistoryChain(chain),{timeoutMs:archiveTimeoutMs,maxRequests:48});
    const archiveTask=async()=>{
      const before=await multi(archive,pools.flatMap(p=>[S.g0,S.g1].map(data=>({to:p.pool,data}))),start.number);
      for(let i=0;i<pools.length;i++){const p=pools[i];try{let old;
        if(!p._growth)throw Error('Current fee growth is unavailable');
        const pair=before.slice(i*2,i*2+2);if(pair.length===2&&pair.every(r=>r.ok&&r.data?.length>=66))old=[word(pair[0].data),word(pair[1].data)];
        else{const code=await archive('eth_getCode',[p.pool,hex(start.number)]);if(code!=='0x')throw Error('Archive fee reading unavailable');old=[0n,0n];}
        p.feeWindow={verified:true,method:'fee_growth',seconds,fromTs:start.ts,toTs:tip.ts,fromBlock:start.number,toBlock:tip.number,
          perL0Day:Number(BigInt.asUintN(256,p._growth[0]-old[0]))/2**128/10**p.token0.decimals*86400/seconds,
          perL1Day:Number(BigInt.asUintN(256,p._growth[1]-old[1]))/2**128/10**p.token1.decimals*86400/seconds};
      }catch{/* A failed archive method does not block independent swap totals. */}}
    };
    const addresses=pools.map(p=>p.pool),from=start.number+1;
    const logTask=async()=>{
      if(!addresses.length)return [];
      if(history.poolLogs)return history.poolLogs(addresses,from,tip);
      return completeUniLogs(history,addresses,from,tip.number);
    };
    const results=await Promise.allSettled([archiveTask(),logTask()]);
    if(results[0].status==='rejected')notes.push('Archive fee growth is unavailable; recent swap evidence was checked independently.');
    if(results[1].status==='rejected')throw results[1].reason;const logs=results[1].value;
    const allowed=new Set(pools.map(p=>p.pool));if(logs.some(l=>!allowed.has(l.address?.toLowerCase())))throw Error('Unexpected pool log');
    for(const p of pools){try{const own=logs.filter(l=>l.address.toLowerCase()===p.pool),initial=uniInitialProtocol(own,p,start.number+1,tip.number),trading=uniObservedTrading(own,p,start.number+1,tip.number,initial);
      if(trading.feeProtocol!==p.feeProtocol)throw Error('Incomplete fee protocol history');p.volume24hUsd=trading.volumeUsd;p.fees24hUsd=trading.feesUsd;p.apr=trading.feesUsd*86400/seconds*365/p.tvlUsd;
      p.tradingWindow={fromTs:start.ts,toTs:tip.ts};
      if(!p.feeWindow&&(trading.coveredSwaps>0||trading.totalSwaps===0))p.feeWindow={verified:true,method:'swap_fee_lower_bound',seconds,fromTs:start.ts,toTs:tip.ts,fromBlock:start.number,toBlock:tip.number,
        perL0Day:trading.perL[0]*86400/seconds,perL1Day:trading.perL[1]*86400/seconds,coveredSwaps:trading.coveredSwaps,totalSwaps:trading.totalSwaps};
    }catch{poolLogCache?.delete(p.pool);discardUniPoolLogs(p.pool);p.status='partial';p.note='Some recent trading data could not be verified.';}}
  }catch(error){historyReason=uniFailureReason(error);remainingPoolBlocks=error.remainingPoolBlocks;notes.push('Some 24-hour trading data is unavailable. Verified prices and fee growth remain available.');}
  for(const p of pools){
    retainUniFeeHistory(p,savedPools);
    delete p._growth;
  }
  return {key:chain.key,name:chain.name,status:notes.length||pools.some(p=>p.status!=='fresh')?'partial':'fresh',quoteComplete,at:tip.ts,block:tip.number,pools,historyReason,...(remainingPoolBlocks?{remainingPoolBlocks}:{}),poolsWithTrading:pools.filter(p=>p.fees24hUsd!==null).length,notes:[...new Set(notes)]};
}
function retainUniFeeHistory(p,savedPools){
  const saved=savedPools.find(old=>old.id===p.id&&old.fee===p.fee&&old.token0?.address===p.token0.address&&old.token1?.address===p.token1.address&&old.at<=p.at);
  if(!p.feeWindow&&saved?.feeWindow?.verified&&p.at-saved.feeWindow.toTs<=8*3600){p.feeWindow=structuredClone(saved.feeWindow);p.feeHistoryRetained=true;}
  if(p.fees24hUsd===null&&saved&&p.at-(saved.tradingWindow?.toTs??saved.at)<=8*3600&&[saved.fees24hUsd,saved.volume24hUsd,saved.apr].every(Number.isFinite)){p.fees24hUsd=saved.fees24hUsd;p.volume24hUsd=saved.volume24hUsd;p.apr=saved.apr;p.tradingWindow=structuredClone(saved.tradingWindow||{toTs:saved.at});p.tradingRetained=true;}
  if(!p.feeWindow||p.fees24hUsd===null||p.feeHistoryRetained||p.tradingRetained){p.status='partial';p.note='Current TVL and price are live. Fee readings keep their own recorded period.';}
}
export async function readUniPools({now=Math.floor(Date.now()/1000),readChain=readUniChain,saved,currentTimeoutMs,historyTimeoutMs,archiveTimeoutMs,maxHistoryRequests,poolLogCache,basePoolLogCache,currentOnly=false,onlyChains=Object.keys(UNI_CHAINS)}={}){
  if(!Array.isArray(onlyChains)||!onlyChains.length||onlyChains.some(key=>!Object.hasOwn(UNI_CHAINS,key)))throw Error('Invalid UNI chain scope');
  const chains=await Promise.all(Object.values(UNI_CHAINS).map(async chain=>{
    if(!onlyChains.includes(chain.key))return {key:chain.key,name:chain.name,status:'unavailable',at:null,pools:[],reason:'not_requested',notes:[]};
    const options={now,savedPools:saved?.pools||[],currentTimeoutMs,historyTimeoutMs,archiveTimeoutMs,maxHistoryRequests,
      poolLogCache:chain.key==='bnb'?poolLogCache:basePoolLogCache,currentOnly};
    const unavailable=e=>({key:chain.key,name:chain.name,status:'unavailable',at:null,pools:[],reason:uniFailureReason(e),notes:['The live pool source could not be reached. Previous readings are retained.']});
    if(!currentOnly){
      try{return await readChain(chain,options);}catch(e){return unavailable(e);}
    }
    // Retry just the missing network from a new pinned head. Never combine
    // partial contracts from different blocks or retry a slow archive read.
    const budget=currentTimeoutMs??5800,until=Date.now()+budget;
    let best;
    for(let attempt=0;attempt<2;attempt++){
      const remaining=until-Date.now();
      if(remaining<=0)break;
      try{
        const timeoutMs=attempt?remaining:Math.min(remaining,Math.ceil(budget*2/3));
        // Two networks x two passes x ten requests leave six Worker calls
        // for wallet balances and rechecking both block hashes.
        const rpc=createUniRpc(chain,{timeoutMs,requestTimeoutMs:1000,maxRequests:10,preferHealthy:true,rotate:attempt>0});
        const row=await readChain(chain,{...options,rpc,currentTimeoutMs:timeoutMs});
        if(row.quoteComplete&&row.pools.length)return row;
        if(!best?.pools.length||row.pools.length)best={...row,quoteComplete:false,status:'partial',reason:'contract_read_failed'};
      }catch(e){
        if(!best?.pools.length)best=unavailable(e);
        if(e.budgetExhausted)break;
      }
    }
    return best||unavailable(Error('UNI reading timed out'));
  }));
  return {schemaVersion:1,checkedAt:now,chains,pools:chains.flatMap(c=>c.pools)};
}
