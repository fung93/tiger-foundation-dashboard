/* Only the fixed Swap and SetFeeProtocol streams from discovered V3 pools. */
import {keccakHex} from './_core.mjs';
import {rpcSources,safeRpcMessage} from './_read-context.mjs';

const hex=n=>'0x'+n.toString(16);
const hash=s=>'0x'+keccakHex(Buffer.from(s).toString('hex')).replace(/^0x/,'');
export const UNI_SWAP_TOPIC=hash('Swap(address,address,int256,int256,uint160,uint128,int24)');
export const UNI_PROTOCOL_TOPIC=hash('SetFeeProtocol(uint8,uint8,uint8,uint8)');
export function uniLogRangeError(error){const text=String(error?.message||'');return !/rate.?limit|request.?limit|too many requests|HTTP 429|quota|capacity|compute units/i.test(text)&&/log.*limit|more than.*(?:results|logs)|block range|range.*(?:large|exceed)|too many results|response size|limited to.*blocks|limit.*(?:blocks|results|logs|range)|query.*(?:exceed|limit)/i.test(text);}

export async function completeUniLogs(rpc,addresses,from,to){
  if(from>to)return [];
  if(addresses.length>1){const out=[];for(const address of addresses)out.push(...await completeUniLogs(rpc,[address],from,to));return out;}
  if(to-from>=5000){const out=[];for(let a=from;a<=to;a+=5000)out.push(...await completeUniLogs(rpc,addresses,a,Math.min(to,a+4999)));return out;}
  try{const logs=await rpc('eth_getLogs',[{address:addresses[0],topics:[[UNI_SWAP_TOPIC,UNI_PROTOCOL_TOPIC]],fromBlock:hex(from),toBlock:hex(to)}]);
    if(!Array.isArray(logs))throw Error('Malformed pool logs');if(logs.length>=10000)throw Error('Log result limit exceeded');return logs;
  }catch(e){
    if(/HTTP 400|invalid (?:topics|params)/i.test(e.message)){
      // Some providers disable OR filters. A full interval needs both the
      // Swap and protocol-fee streams, with no missing blocks in either.
      const rows=[];
      for(const topic of [UNI_SWAP_TOPIC,UNI_PROTOCOL_TOPIC]){
        const logs=await rpc('eth_getLogs',[{address:addresses[0],topics:[topic],fromBlock:hex(from),toBlock:hex(to)}]);
        if(!Array.isArray(logs)||logs.length>=10000||logs.some(l=>l.topics?.[0]!==topic))throw Error('Unverified pool log interval');
        rows.push(...logs);
      }
      return rows;
    }
    if(!uniLogRangeError(e)||from>=to)throw e;
    const mid=Math.floor((from+to)/2);return [...await completeUniLogs(rpc,addresses,from,mid),...await completeUniLogs(rpc,addresses,mid+1,to)];}
}

const archive='https://56.rpc.thirdweb.com';
export const poolHistoryChain=chain=>chain.key==='bnb'
  ?{...chain,rpcs:[...new Set([...chain.rpcs.slice(0,2),archive,...chain.rpcs.slice(2)])]}:chain;
// A warm Worker may have scanned only part of a day before reaching its
// allowance. Keep immutable public log data only, never a request or promise.
// A prefix is never a total and has to pass the old head check before reuse.
const recentLogs=new Map();
export const discardUniPoolLogs=address=>recentLogs.delete(address);
async function resumePool(cache,address,from,tip,rpc){
  const prior=cache?.get(address);
  if(!prior||prior.from>from||prior.end<from||prior.tip.number>tip.number
    ||tip.ts-prior.tip.ts>86400||prior.tip.ts>tip.ts)return;
  const header=tip.number===prior.tip.number?tip:await rpc('eth_getBlockByNumber',[hex(prior.tip.number),false]);
  if(header?.hash!==prior.tip.hash){
    cache.delete(address);
    return;
  }
  return {end:prior.end,logs:prior.logs.filter(log=>Number(log.blockNumber)>=from)};
}
function retainPrefix(cache,address,from,end,tip,logs){
  if(!cache||end<from||logs.length>10000)return;
  // Never save overlapping log identities, even in an interrupted scan.
  if(new Set(logs.map(l=>Number(l.blockNumber)+':'+Number(l.logIndex))).size!==logs.length)return;
  const prior=cache.get(address);
  if(prior&&prior.end>end&&prior.tip.ts>=tip.ts)return;
  cache.set(address,{from,end,tip:{...tip},logs:logs.slice()});
  if(cache.size>8)cache.delete(cache.keys().next().value);
}
const topics=[UNI_SWAP_TOPIC,UNI_PROTOCOL_TOPIC];
const read=(id,method,params)=>({jsonrpc:'2.0',id,method,params});

// BNB produces about 192,000 blocks a day. Keep each log query small but
// send up to eight together, proving the chain and exact head in every group.
async function readBatch(send,url,filters,tip,chainId){
  const calls=[read(0,'eth_chainId',[]),read(1,'eth_getBlockByNumber',[hex(tip.number),false]),
    ...filters.map((filter,i)=>read(i+2,'eth_getLogs',[filter]))];
  const replies=await send(url,calls);
  if(!Array.isArray(replies)||replies.length!==calls.length)throw Error(safeRpcMessage(replies?.error?.message||'Incomplete pool log response'));
  const ordered=[];
  for(const reply of replies){
    const id=reply?.id;
    if(!Number.isInteger(id)||id<0||id>=calls.length||ordered[id])throw Error('Unverified pool log response');
    if(reply.error)throw Error(safeRpcMessage(reply.error.message));
    ordered[id]=reply;
  }
  if(Number(ordered[0].result)!==chainId)throw Error('RPC chain does not match');
  const head=ordered[1].result;
  if(Number(head?.number)!==tip.number||head.hash!==tip.hash)throw Error('Pool block changed during the reading');
  return filters.flatMap((filter,i)=>checkedLogs(ordered[i+2].result,filter));
}

function checkedLogs(logs,filter){
  if(!Array.isArray(logs))throw Error('Incomplete pool logs');
  if(logs.length>=10000)throw Error('Log result limit exceeded');
  const allowed=filter.topics.flat(),from=Number(filter.fromBlock),to=Number(filter.toBlock);
  for(const log of logs){
    const block=Number(log?.blockNumber);
    if(!Number.isSafeInteger(block)||block<from||block>to||log.address?.toLowerCase()!==filter.address
      ||log.removed||!allowed.includes(log.topics?.[0])||!/^0x[0-9a-f]{64}$/i.test(log.transactionHash||'')
      ||!/^0x[0-9a-f]+$/i.test(log.logIndex||'')||!Number.isSafeInteger(Number(log.logIndex))
      ||log.data?.length!==(log.topics[0]===UNI_SWAP_TOPIC?322:258)||!/^0x[0-9a-f]+$/i.test(log.data))
      throw Error('Unverified pool log interval');
  }
  return logs;
}

// A range cap can change even during a single request. Always shrink
// the *actual* rejected interval, including a short final tail.
function smallerSpan(size){
  return [10000,5000,1000].find(n=>n<size)??Math.floor(size/2);
}
const rangeRejected=error=>uniLogRangeError(error)||/HTTP 413|max(?:imum)? [\d,]+ blocks/i.test(error.message);
const unsupportedFilter=error=>/HTTP 400|invalid (?:topics|params)/i.test(error.message);

// For one low-volume V3 pool an individual range read often covers the
// whole missing tail. Avoid eight simultaneous log RPCs and a burst of
// protocol-only scans. Check the same endpoint's chain and pinned block
// before accepting any events. A provider range limit reduces the span,
// whereas a quota error ends this provider's turn.
async function readPoolTail({url,chainId,send,tip,address,start,span,deadline,now,sleep,accept}){
  let next=0;
  const call=async(method,params)=>{
    if(next>=deadline)throw Error('Pool reading limit reached');
    if(next>now())await sleep(next-now());
    if(now()>=deadline)throw Error('Pool reading limit reached');
    next=now()+(url===archive?1100:method==='eth_getLogs'?(span<=1000?600:350):0);
    const res=await send(url,read(1,method,params));
    if(res?.error)throw Error(safeRpcMessage(res.error.message));
    if(res?.id!==1||!Object.hasOwn(res,'result'))throw Error('Incomplete pool response');
    return res.result;
  };
  if(Number(await call('eth_chainId',[]))!==chainId)throw Error('RPC chain does not match');
  const head=await call('eth_getBlockByNumber',[hex(tip.number),false]);
  if(Number(head?.number)!==tip.number||head.hash!==tip.hash)throw Error('Pool block changed during the reading');
  let cursor=start,separate=false;
  while(cursor<=tip.number){
    const end=Math.min(tip.number,cursor+span-1);
    try{
      const group=[];
      for(const topic of separate?topics:[topics]){
        const filter={address,topics:[topic],fromBlock:hex(cursor),toBlock:hex(end)};
        group.push(...checkedLogs(await call('eth_getLogs',[filter]),filter));
      }
      accept(end,group);
      cursor=end+1;
    }catch(error){
      if(error.budgetExhausted)throw error;
      if(!separate&&!rangeRejected(error)&&unsupportedFilter(error))separate=true;
      else if(end>cursor&&(rangeRejected(error)||/HTTP 400/.test(error.message))){
        span=smallerSpan(end-cursor+1);
        // Prefer another peer over tens of thousands of tiny queries.
        if(span<250&&tip.number-cursor>=5000)throw error;
      }else throw error;
    }
  }
}

export async function batchedUniPoolLogs(chain,rpc,addresses,from,tip,{deadline,send,
  individualTopics=false,adaptive=false,resume=false,cache=resume&&chain.key==='bnb'?recentLogs:null,now=Date.now,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}){
  if(![56,8453].includes(chain.id)||!/^0x[0-9a-f]{64}$/i.test(tip.hash)||!Number.isSafeInteger(from)||!Number.isSafeInteger(tip.number)
    ||from<1||addresses.some(a=>!/^0x[0-9a-f]{40}$/.test(a)))throw Error('Invalid UNI pool interval');
  const sources=rpcSources(chain.key,poolHistoryChain(chain).rpcs);
  const direct=chain.key==='bnb'?new Set([sources[0],archive,...chain.rpcs.slice(0,2)]):sources.slice(0,2);
  let peer=0,step=5000,separate=false,nextSend=0;
  const single=async(method,params)=>checkedLogs(await rpc(method,params),params[0]);
  const rows=[];
  for(const address of addresses){
    const prior=await resumePool(cache,address,from,tip,rpc);
    const logs=prior?.logs||[];
    let cursor=prior?prior.end+1:from,headChanged=false;
    try{
      if(adaptive&&cursor<=tip.number&&(chain.key==='bnb'||tip.number-cursor<5000)){
        // Try paced reads on the independent peers before sending batches.
        // A burst can exhaust the very same quota needed for single calls.
        for(const url of direct){
          if(cursor>tip.number)break;
          try{
            await readPoolTail({url,chainId:chain.id,send,tip,address,start:cursor,deadline,now,sleep,
              span:url===sources[0]?(individualTopics?5000:48000):1000,
              accept:(end,group)=>{for(const log of group)logs.push(log);cursor=end+1;}});
          }catch(error){
            if(error.budgetExhausted||/Pool reading limit reached/.test(error.message))throw error;
            // sendLogs also enforces the peer's cooldown on other formats.
            if(url===sources[peer]&&/HTTP (401|403|429)|rate.?limit|too many requests|quota|capacity/i.test(error.message))peer++;
          }
        }
      }
      let singleSpan=chain.key==='bnb'?1000:5000;
      while(cursor<=tip.number){
        if(peer>=sources.length){
          // BNB peers can reject groups and 5,000-block requests while
          // still accepting individual 1,000-block queries. Keep progress
          // at whole intervals, including both event types.
          const last=Math.min(cursor+singleSpan-1,tip.number);
          try{
            // Commit each smaller interval before attempting the next.
            // Both streams must cover exactly the same blocks.
            if(individualTopics||adaptive&&chain.key==='bnb'){
              const group=[];
              for(const topic of topics)group.push(...await single('eth_getLogs',[{
                address,topics:[topic],fromBlock:hex(cursor),toBlock:hex(last)
              }]));
              logs.push(...group);
            }else logs.push(...await completeUniLogs(single,[address],cursor,last));
            cursor=last+1;
          }catch(error){
            if(last===cursor||!rangeRejected(error)||error.budgetExhausted)throw error;
            singleSpan=smallerSpan(last-cursor+1);
          }
          continue;
        }
        const url=sources[peer],filters=[];
        let end=cursor;
        while(end<=tip.number&&filters.length<8){
          const last=Math.min(end+step-1,tip.number);
          for(const topic of separate?topics:[topics]){
            filters.push({address,topics:[topic],fromBlock:hex(end),toBlock:hex(last)});
          }
          end=last+1;
        }
        if(nextSend>=deadline)throw Error('Pool reading limit reached');
        if(nextSend>now())await sleep(nextSend-now());
        const at=now();
        if(at>=deadline)throw Error('Pool reading limit reached');
        nextSend=at+(url===archive?1100:1000);
        try{
          const group=await readBatch(send,url,filters,tip,chain.id);
          for(const log of group)logs.push(log);
          cursor=end;
        }catch(error){
          if(error.budgetExhausted||/Pool reading limit reached/.test(error.message))throw error;
          // Some peers reject the OR filter, others allow only 1,000 blocks.
          // Prefer another full-size peer if a smaller scan cannot finish in time.
          const remaining=tip.number-cursor+1,slots=Math.floor((deadline-now())/1000);
          if(!separate&&unsupportedFilter(error)&&remaining<=slots*4*step){
            separate=true;continue;
          }
          if(step>1000&&(uniLogRangeError(error)||/HTTP 400/.test(error.message))&&remaining<=slots*(separate?4:8)*1000){
            step=1000;continue;
          }
          peer++;
          step=sources[peer]===archive?1000:5000;
          separate=false;
          nextSend=0;
        }
      }
      if(peer>=sources.length||adaptive&&cursor-1>(prior?.end??0)){
        const head=await rpc('eth_getBlockByNumber',[hex(tip.number),false]);
        if(head?.hash!==tip.hash){
          headChanged=true;
          cache?.delete(address);
          throw Error('Pool block changed during the reading');
        }
      }
    }catch(error){
      // Cursor advances only after the full response (both topics) passes.
      // A failure in the next request cannot invalidate earlier intervals.
      // Recheck the pinned hash before resuming, whatever the error code.
      if(!headChanged&&cursor>from){
        retainPrefix(cache,address,from,cursor-1,tip,logs);
        if(cache?.get(address)?.end===cursor-1&&cursor<=tip.number)
          error.remainingPoolBlocks=tip.number-cursor+1;
      }
      throw error;
    }
    // Do not extend any published observation until the complete stream
    // passes the normal protocol, identity, swap and duplicate checks.
    retainPrefix(cache,address,from,cursor-1,tip,logs);
    for(const log of logs)rows.push(log);
  }
  return rows;
}
