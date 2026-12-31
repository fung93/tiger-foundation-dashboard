import {PRIOR_WALLETS,OLD_THROUGH} from '../vault-config.mjs';
/* Fixed read-only transfer queries; batch IDs and every result are verified.
   Providers commonly cap a log interval at 50,000 blocks. Batching preserves that
   limit while avoiding thousands of separate HTTP requests during backfill. */
import {TRANSFER} from '../uni-trade-core.mjs';
import {CFG,pad} from './_core.mjs';
import {uniLogRangeError} from './_uni-reader.mjs';
import {publicReadFetch,peerHealth,rpcSources,safeRpcMessage} from './_read-context.mjs';
const extra={base:['https://base.drpc.org','https://base.llamarpc.com'],bnb:['https://56.rpc.thirdweb.com']};
const unsupportedBatches=new Map(),livePeers=new Map();
const rateLimited=error=>/\b429\b|rate.?limit|too many requests|quota|capacity/i.test(error?.message||'');
export function createUniTransferBatch(chain,{legacy=false,fetcher=publicReadFetch,timeoutMs=jobTimeout(),maxRequests=8000,requestTimeoutMs=10000,tokenAddresses=[chain.uni.address],preferHealthy=false,job=false,recentTip,paceWallet=false,adaptiveWallet=false}={}){
 if(recentTip&&(!Number.isSafeInteger(recentTip.number)||recentTip.number<1||!/^0x[0-9a-f]{64}$/i.test(recentTip.hash)))throw Error('Invalid UNI transfer head');
 const pinned=recentTip&&'0x'+recentTip.number.toString(16);
 const paced=paceWallet&&chain.key==='bnb'&&!!pinned;
 // Only a live, scoped UNI scan can return a shorter, verified prefix.
 // Scheduled and historical callers always request an exact interval.
 const adaptive=adaptiveWallet&&chain.key==='bnb'&&!!pinned&&preferHealthy&&!job;
 if(adaptiveWallet&&!adaptive)throw Error('Invalid live wallet mode');
 const retries=job&&!preferHealthy&&chain.key==='bnb'?(paced?4:2):0;
 const checkHead=reply=>{
  if(reply?.error)throw Error(safeRpcMessage(reply.error.message));
  if(reply?.result?.number!==pinned||reply.result.hash!==recentTip.hash)throw Error('UNI transfer head changed');
 };
 const allowed=new Set([chain.uni.address,...chain.stables.map(t=>t.address)]);
 if(!Array.isArray(tokenAddresses)||!tokenAddresses.length||tokenAddresses.some(a=>!allowed.has(a)))throw Error('Invalid fixed strategy token set');
 const first=chain.rpcs.filter(u=>u.includes('publicnode')),other=chain.rpcs.filter(u=>!u.includes('publicnode')),extras=extra[chain.key]||[];
 // Prefer the single-query archive over peers that disable BNB logs when
 // pacing. Batch readers prefer peers with wider block intervals.
 const archiveFirst=paced||!preferHealthy&&chain.key!=='bnb';
 const peers=[...new Set(archiveFirst?[...first,...extras,...other]:[...first,...other,...extras])];
 if(pinned&&!paced)peers.sort((a,b)=>Number(a.includes('rpc.thirdweb.com'))-Number(b.includes('rpc.thirdweb.com')));
 if(adaptive&&paced)peers.sort((a,b)=>walletOrder(a)-walletOrder(b));
 function walletOrder(url){
  if(url.includes('publicnode'))return 0;
  if(url.includes('pocket.network'))return 1;
  return url.includes('rpc.thirdweb.com')?2:3;
 }
 const sources=rpcSources(chain.key,peers);
 const peerKey=chain.id+':'+sources.join(','),until=Date.now()+timeoutMs,owners=(legacy?PRIOR_WALLETS:CFG.wallets.map(w=>w.address)).map(o=>'0x'+pad(o));
 const facts=(fetcher===publicReadFetch&&peerHealth('transfers:'+peerKey))||{verified:new Set(),cooldown:new Map(),failures:new Map(),preferred:0},verified=facts.verified;
 let used=0,preferred=preferHealthy?livePeers.get(peerKey)||sources[facts.preferred]:null,nextArchiveSend=0;
 const nextBatch=new Map(),spanByPeer=new Map();
 async function send(url,payload){if(url.includes('rpc.thirdweb.com')){const slot=Math.max(Date.now(),nextArchiveSend);
   if(slot>=until)throw Error('UNI transfer reading limit reached');nextArchiveSend=slot+1100;if(slot>Date.now())await new Promise(resolve=>setTimeout(resolve,slot-Date.now()));}
  else if((paced||adaptive)&&payload.method==='eth_getLogs'){
   const slot=Math.max(Date.now(),nextBatch.get(url)||0);
   if(slot>=until)throw Error('UNI transfer reading limit reached');
   nextBatch.set(url,slot+(adaptive?350:500));
   if(slot>Date.now())await new Promise(resolve=>setTimeout(resolve,slot-Date.now()));
  }
  // A BNB checkpoint can fan out to eight log queries. Pace consecutive
  // scheduled batches on the same node instead of spending its quota in a burst.
  if(job&&pinned&&chain.key==='bnb'&&Array.isArray(payload)){
   const slot=Math.max(Date.now(),nextBatch.get(url)||0);
   if(slot>=until)throw Error('UNI transfer reading limit reached');
   nextBatch.set(url,slot+1000);
   if(slot>Date.now())await new Promise(resolve=>setTimeout(resolve,slot-Date.now()));
  }
  if(Date.now()>=until||used+(Array.isArray(payload)?payload.length:1)>maxRequests)throw Error('UNI transfer reading limit reached');used+=Array.isArray(payload)?payload.length:1;
  const controller=new AbortController();let timer;const expired=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('UNI transfer source timed out'));},Math.max(1,Math.min(requestTimeoutMs,until-Date.now())));});
  try{return await Promise.race([(async()=>{const r=await fetcher(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:controller.signal,redirect:'manual'});
   if(!r.ok||r.redirected){
    const error=Error('UNI transfer source HTTP '+r.status);
    const after=r.status===429&&r.headers?.get?.('retry-after');
    if(after)error.retryAt=/^\d+$/.test(after)?Date.now()+Number(after)*1000:Date.parse(after);
    throw error;
   }
   return r.json();})(),expired]);}finally{clearTimeout(timer);}
 }
 async function single(url,filter){
  try{const reply=await send(url,{jsonrpc:'2.0',id:1,method:'eth_getLogs',params:[filter]});
   if(reply?.error)throw Object.assign(Error(safeRpcMessage(reply.error.message||'UNI log request failed')),{rpcCode:reply.error.code});
   if(reply?.id!==1||!Array.isArray(reply.result))throw Error('Incomplete UNI transfer result');
   if(reply.result.length>=10000)throw Error('UNI log result limit reached');return reply.result;
  }catch(error){const from=Number(BigInt(filter.fromBlock)),to=Number(BigInt(filter.toBlock));
   if(adaptive)throw error;
   if(paced&&(rateLimited(error)||error.budgetExhausted))throw error;
   if(paced&&to>from&&(uniLogRangeError(error)||/HTTP 413/.test(error.message)||/HTTP 400/.test(error.message)&&to-from>=1000)){
    // Remember a lower range cap for both directions and later windows.
    // The caller commits nothing unless every piece and the head verify.
    const span=[1000,500,250,100].find(n=>n<=to-from)??Math.floor((to-from+1)/2);
    spanByPeer.set(url,Math.min(span,spanByPeer.get(url)??Infinity));
    const rows=[];
    for(let a=from;a<=to;a+=span)rows.push(...await single(url,{...filter,
     fromBlock:'0x'+a.toString(16),toBlock:'0x'+Math.min(a+span-1,to).toString(16)}));
    return rows;
   }
   // Foreground checks try another peer first and can shrink the next interval.
   // Archive jobs have a longer budget to split and exhaust this exact range.
   // Some BNB peers accept JSON-RPC but reject an OR of indexed wallets,
   // even for a single request. Retry each fixed wallet separately, never
   // widening the filter. Both responses must succeed before this can return.
   if(chain.key==='bnb'&&/HTTP 400|invalid (?:topics|params)/i.test(error.message)){
    const side=filter.topics.findIndex(Array.isArray);
    if(side>0){
     const logs=[];
     for(const owner of owners){
      const topics=filter.topics.slice();topics[side]=owner;
      if(topics.at(-1)===null)topics.pop();
      logs.push(...await single(url,{...filter,topics}));
     }
     return logs;
    }
   }
   const rejectedRange=chain.key==='bnb'&&/HTTP 400/.test(error.message)&&to-from>=1000;
   if(paced||preferHealthy||(!uniLogRangeError(error)&&!rejectedRange)||from>=to)throw error;
   const middle=Math.floor((from+to)/2);
   return [...await single(url,{...filter,toBlock:'0x'+middle.toString(16)}),...await single(url,{...filter,fromBlock:'0x'+(middle+1).toString(16)})];
  }
 }
 async function singles(url,part,rows){let next=0;
  await Promise.all(Array.from({length:Math.min(paced||url.includes('rpc.thirdweb.com')?1:2,part.length)},async()=>{
   try{while(next<part.length){const item=part[next++];rows[item.parent].push(...await single(url,item.filter));}}
   catch(error){next=part.length;throw error;}
  }));
  if(pinned){
   const header=await send(url,{jsonrpc:'2.0',id:1,method:'eth_getBlockByNumber',params:[pinned,false]});
   if(header?.id!==1)throw Error('Incomplete UNI transfer header');
   checkHead(header);
  }
 }
 // Read the two directions as one interval. A provider cap shrinks the
 // endpoint for BOTH queries. Never combine a successful half with a retry.
 const separateOwners=new Set();
 async function walletWindow(url,filters){
  const from=Number(filters[0].fromBlock),to=Number(filters[0].toBlock);
  let span=Math.min(to-from+1,spanByPeer.get(url)??(url.includes('rpc.thirdweb.com')?1000:20000));
  for(;;){
   const through=from+span-1,rows=[[],[]];
   try{
    for(const [i,filter] of filters.entries()){
     const side=i+1;
     for(const wallets of separateOwners.has(url)?owners:[owners]){
      const topics=[TRANSFER,null,null];topics[side]=wallets;
      if(side===1)topics.pop();
      const list=await single(url,{...filter,topics,toBlock:'0x'+through.toString(16)});
      if(list.some(log=>!owners.includes(log?.topics?.[side]?.toLowerCase())||
         typeof wallets==='string'&&log.topics[side].toLowerCase()!==wallets))throw Error('Wrong UNI transfer direction');
      rows[i].push(...list);
     }
     if(rows[i].length>=10000)throw Error('UNI transfer result limit reached');
    }
    const header=await send(url,{jsonrpc:'2.0',id:1,method:'eth_getBlockByNumber',params:[pinned,false]});
    if(header?.id!==1)throw Error('Incomplete UNI transfer header');
    checkHead(header);
    return {through,rows};
   }catch(error){
    if(error.budgetExhausted||rateLimited(error))throw error;
    const rejected=/HTTP 400|invalid (?:topics|params)/i.test(error.message);
    if(rejected&&!separateOwners.has(url)&&!uniLogRangeError(error)&&span<=1000){
     separateOwners.add(url);continue;
    }
    if(!rejected&&!uniLogRangeError(error)&&!/HTTP 413|result limit|maximum allowed number of requested blocks/i.test(error.message))throw error;
    const smaller=[5000,1000,500,250].find(n=>n<span);
    if(!smaller)throw error;
    span=smaller;spanByPeer.set(url,span);
   }
  }
 }
 const narrowPeers=new Set();
 function remember(url){
  preferred=url;facts.preferred=sources.indexOf(url);
  if(preferHealthy){
   livePeers.set(peerKey,url);
   if(livePeers.size>32)livePeers.delete(livePeers.keys().next().value);
  }
 }
 async function read(filters,ordered){
  let last;
  for(const url of ordered){
   if((facts.cooldown.get(url)||0)>Date.now()){last=facts.failures.get(url)||last;continue;}
   try{
    if(!verified.has(url)){
     const j=await send(url,{jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]});
     if(rateLimited(j?.error))throw Error(safeRpcMessage(j.error.message));
     if(j.error||Number(BigInt(j.result))!==chain.id)throw Error('UNI transfer chain mismatch');
     verified.add(url);
    }
    const archive=url.includes('rpc.thirdweb.com'),small=pinned||chain.key==='bnb';
    // Preserve the pinned batch path for large backlogs. Narrow peers and
    // short tails use paced queries that can verify a smaller prefix.
    if(adaptive&&(paced||archive||narrowPeers.has(url)||(unsupportedBatches.get(url)||0)>Date.now())){
     const window=await walletWindow(url,filters);
     remember(url);
     return window;
    }
    let narrowed;
    const narrow=async()=>{
     narrowPeers.add(url);
     narrowed=await walletWindow(url,filters);
    };
    const step=spanByPeer.get(url)??(archive?1000:small?5000:50000);
    const pieces=filters.flatMap((filter,parent)=>{const from=Number(BigInt(filter.fromBlock)),to=Number(BigInt(filter.toBlock)),result=[];
      // Omit the unused trailing wildcard. Some nodes reject [Transfer,owners,null].
      if(pinned&&filter.topics.at(-1)===null)filter={...filter,topics:filter.topics.slice(0,-1)};
      for(let a=from;a<=to;a+=step)result.push({parent,filter:{...filter,fromBlock:'0x'+a.toString(16),toBlock:'0x'+Math.min(to,a+step-1).toString(16)}});return result;});
    const rows=filters.map(()=>[]);
    // A failed piece prevents committing any of this checkpoint's movements.
    const size=paced?pieces.length:pinned?8:small||archive?10:100,parallel=small||archive?1:2;
    for(let offset=0;offset<pieces.length;offset+=size*parallel)await Promise.all(Array.from({length:parallel},(_,i)=>pieces.slice(offset+i*size,offset+(i+1)*size)).filter(part=>part.length).map(async part=>{
      if(paced||(unsupportedBatches.get(url)||0)>Date.now())return singles(url,part,rows);
      let replies;
      const queries=part.map(({filter},id)=>({jsonrpc:'2.0',id,method:'eth_getLogs',params:[filter]}));
      if(pinned)queries.push({jsonrpc:'2.0',id:part.length,method:'eth_getBlockByNumber',params:[pinned,false]});
      try{replies=await send(url,queries);}
      catch(error){if(!/HTTP (400|403|405|413|415)|batch.*(?:unsupported|not supported|disabled)/i.test(error.message))throw error;replies=null;}
      const ids=new Set(),shape=Array.isArray(replies)&&replies.length===queries.length&&replies.every(reply=>{
        if(!reply||!Number.isInteger(reply.id)||reply.id<0||reply.id>=queries.length||ids.has(reply.id))return false;ids.add(reply.id);return true;
      });
      if(rateLimited(replies?.error))throw Error(safeRpcMessage(replies.error.message));
      if(!shape){
       unsupportedBatches.set(url,Date.now()+600000);
       if(unsupportedBatches.size>32)unsupportedBatches.delete(unsupportedBatches.keys().next().value);
       return adaptive?narrow():singles(url,part,rows);
      }
      if(pinned){
       checkHead(replies.find(reply=>reply.id===part.length));
       replies=replies.filter(reply=>reply.id<part.length);
      }
      const failed=replies.find(reply=>reply.error||!Array.isArray(reply.result)||reply.result.length>=10000);
      if(failed){
       const error=Object.assign(Error(safeRpcMessage(failed.error?.message||'Incomplete UNI log result')),{rpcCode:failed.error?.code});
       if(adaptive&&!rateLimited(error)&&(uniLogRangeError(error)||/invalid (?:topics|params)/i.test(error.message)))return narrow();
       if(rateLimited(error)
         ||error.rpcCode===-32005&&!uniLogRangeError(error)||preferHealthy&&uniLogRangeError(error))throw error;
       return singles(url,part,rows);
      }
      for(const reply of replies)rows[part[reply.id].parent].push(...reply.result);
    }));
    if(rows.some(row=>row.length>=10000))throw Error('UNI transfer result limit reached');
    remember(url);return narrowed||rows;
   }catch(error){if(error?.budgetExhausted)throw error;last=error;facts.failures.set(url,error);
    if(/chain mismatch/.test(error.message))facts.cooldown.set(url,Infinity);
    else if(/HTTP (401|403)|pruned|historical logs unavailable/i.test(error.message))facts.cooldown.set(url,Date.now()+60000);
    else if(rateLimited(error))facts.cooldown.set(url,Math.max(Date.now()+10000,error.retryAt||0));
   }
  }
  throw last||Error('UNI transfer history unavailable');
 }
 return async filters=>{
  if(!Array.isArray(filters)||!filters.length||filters.length>40)throw Error('Invalid UNI transfer batch');
  for(const f of filters){
   if(legacy&&Number(f.toBlock)>OLD_THROUGH[chain.key])throw Error('Former Vault history ends at the transfer.');
   const sides=f.topics?.slice(1).filter(Array.isArray);if(!tokenAddresses.includes(f.address)||f.topics?.[0]!==TRANSFER||sides.length!==1||JSON.stringify(sides[0])!==JSON.stringify(owners)
    ||Number(BigInt(f.toBlock))-Number(BigInt(f.fromBlock))<0||Number(BigInt(f.toBlock))-Number(BigInt(f.fromBlock))>=50000
    ||pinned&&Number(BigInt(f.toBlock))>recentTip.number)throw Error('Invalid fixed UNI transfer query');}
  if(adaptive&&(filters.length!==2||Number(filters[0].toBlock)-Number(filters[0].fromBlock)>=20000||filters.some((f,i)=>f.address!==chain.uni.address||!Number.isSafeInteger(Number(f.fromBlock))||Number(f.fromBlock)<0||
    f.fromBlock!==filters[0].fromBlock||f.toBlock!==filters[0].toBlock||!Array.isArray(f.topics[i+1]))))
   throw Error('Invalid wallet directions');
  let ordered=preferred?[preferred,...sources.filter(url=>url!==preferred)]:sources;
  // Only the scheduled BNB collector can wait for throttled peers. Retry
  // the whole interval with fresh rows and the original time/request limits.
  for(let attempt=0;attempt<=retries;attempt++){
   try{return await read(filters,ordered);}
   catch(error){
    if(attempt>=retries||error?.budgetExhausted||used>=maxRequests)throw error;
    ordered=ordered.filter(url=>rateLimited(facts.failures.get(url)));
    if(!ordered.length)throw error;
    const ready=Math.max(Math.min(...ordered.map(url=>facts.cooldown.get(url))),
      paced?Date.now()+10000*2**attempt:0);
    if(ready>=until||Date.now()>=until)throw error;
    const wait=ready-Date.now();
    if(wait>0)await new Promise(resolve=>setTimeout(resolve,wait));
   }
  }
 };
}
function jobTimeout(){return 240000;}
