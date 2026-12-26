/* Only public V3 pool events. No accounts, request state or RPC addresses.
   The digest detects incomplete storage. The reader independently rechecks
   the saved chain head before using any interval, even an empty one. */
import {createHash} from 'node:crypto';
import {UNI_SWAP_TOPIC,UNI_PROTOCOL_TOPIC} from './_uni-pool-logs.mjs';
import {fetchJSON,requestOrigin} from './_live-cache.mjs';

const topics=[UNI_SWAP_TOPIC,UNI_PROTOCOL_TOPIC];
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const positive=n=>Number.isSafeInteger(n)&&n>0;
const hex=n=>'0x'+n.toString(16);
const hash=s=>typeof s==='string'&&/^0x[0-9a-f]{64}$/i.test(s);

function unpack({address,from,end,tip,events}){
  if(!/^0x[0-9a-f]{40}$/.test(address)||!positive(from)||!positive(end)||from>end||end>tip?.number
    ||!positive(tip?.number)||tip.number-from>500000||!positive(tip.ts)||!hash(tip.hash)
    ||!Array.isArray(events)||events.length>10000)throw Error('Invalid pool coverage');
  const seen=new Set();
  const logs=events.map(event=>{
    if(!Array.isArray(event)||event.length!==5)throw Error('Invalid pool event');
    const [block,index,transactionHash,kind,data]=event,key=block+':'+index;
    if(!positive(block)||block<from||block>end||!Number.isSafeInteger(index)||index<0||!hash(transactionHash)
      ||![0,1].includes(kind)||typeof data!=='string'||data.length!==(kind===0?322:258)
      ||!/^0x[0-9a-f]+$/i.test(data)||seen.has(key))throw Error('Invalid pool event identity');
    seen.add(key);
    return {address,blockNumber:hex(block),logIndex:hex(index),transactionHash,topics:[topics[kind]],data};
  });
  return [address,{from,end,tip,logs}];
}
export function encodePoolCheckpoint(cache,chain=56){
  if(![56,8453].includes(chain))throw Error('Unknown pool chain');
  const entries=[];
  for(const [address,{from,end,tip,logs}] of cache){
    const row={address,from,end,tip:{number:tip.number,ts:tip.ts,hash:tip.hash},
      events:logs.map(l=>[Number(l.blockNumber),Number(l.logIndex),l.transactionHash,topics.indexOf(l.topics[0]),l.data])};
    unpack(row);
    entries.push(row);
  }
  return {version:1,chain,entries,checksum:digest(entries)};
}
export function decodePoolCheckpoint(value,chain=56){
  if(value?.version!==1||![56,8453].includes(chain)||value.chain!==chain||!Array.isArray(value.entries)||value.entries.length>8||
    digest(value.entries)!==value.checksum)throw Error('Invalid pool checkpoint');
  const cache=new Map(value.entries.map(unpack));
  if(cache.size!==value.entries.length)throw Error('Duplicate pool checkpoint');
  return cache;
}

// The deployed snapshot seeds cold regions. A data-centre cache retains
// newer verified progress across separate Worker instances and deployments.
const memory={bnb:new Map(),base:new Map()};
export async function openPoolCheckpoint(req,edge=globalThis.caches?.default,network='bnb'){
  if(!Object.hasOwn(memory,network))throw Error('Unknown pool chain');
  const local=memory[network],chain=network==='bnb'?56:8453;
  const cache=new Map(local);
  const merge=value=>{
    for(const [address,row] of decodePoolCheckpoint(value,chain)){
      const prior=cache.get(address);
      if(!prior||row.end>prior.end||row.end===prior.end&&row.tip.ts>prior.tip.ts)cache.set(address,row);
    }
  };
  let key;
  if(req.snapshotFetch){
    const origin=requestOrigin(req);
    key=new Request(origin+'/api/internal/uni-'+network+'-v1');
    await Promise.allSettled([
      fetchJSON(origin+'/uni-'+network+'-logs.json',{timeoutMs:2000,fetcher:req.snapshotFetch}).then(merge),
      edge?.match(key).then(r=>r?.json()).then(value=>{if(value)merge(value);})
    ]);
  }
  // A later transient cache or asset failure should still be able to use
  // this seed. Only immutable rows enter memory, never pending network I/O.
  for(const [address,row] of cache)if(!local.has(address)||local.get(address).end<row.end)local.set(address,row);
  while(local.size>8)local.delete(local.keys().next().value);
  const initial=new Map(cache);
  async function save(){
    if([...cache].every(([address,row])=>initial.get(address)===row)&&cache.size===initial.size)return;
    for(const [address,row] of initial)if(!cache.has(address)&&local.get(address)===row)local.delete(address);
    for(const [address,row] of cache){
      if(!local.has(address)||local.get(address)===initial.get(address)||local.get(address).end<=row.end)local.set(address,row);
    }
    while(local.size>8)local.delete(local.keys().next().value);
    if(key&&edge)await edge.put(key,Response.json(encodePoolCheckpoint(cache,chain),{headers:{'cache-control':'public, max-age=86400'}}));
  }
  return {cache,save};
}
