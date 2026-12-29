/* The archive RPC can supply a whole week. The other Katana peers cap
   eth_getLogs at 1,000 and 100 blocks. Pin saved events to the last
   verified block so those peers can cover a routine refresh independently. */
import {createHash} from 'node:crypto';
import {publicReadFetch,publicReadStats} from './_read-context.mjs';
import {createLiveCache,fetchJSON} from './_live-cache.mjs';
import {validAvkatRates} from '../vkat-core.mjs';
import {katDayReadings,readCompounds,summarizeCompounds} from './_avkat-compounds.mjs';

const DAY=86400,date=ts=>new Date((ts+28800)*1000).toISOString().slice(0,10);
const hash=v=>typeof v==='string'&&/^0x[0-9a-f]{64}$/i.test(v);
const checksum=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function packCompounds({head,block,hash,rows,prices,rates}){
  const data={version:1,head,block,hash,prices,rates,
    events:rows.map(r=>[r.h,r.hash,r.raw.toString()])};
  return {data,checksum:checksum(data)};
}
export function unpackCompounds(value,now){
  const d=value?.data;
  if(d?.version!==1||!Number.isSafeInteger(d.head)||d.head>now+30||now-d.head>7*DAY||
     !Number.isSafeInteger(d.block)||d.block<=0||!hash(d.hash)||!Array.isArray(d.prices)||
     d.prices.length!==7||!d.prices.every(q=>q===null||Number.isFinite(q)&&q>0)||
     d.rates!==undefined&&!validAvkatRates(d.rates)||
     !Array.isArray(d.events)||!d.events.length||d.events.length>=1000||
     checksum(d)!==value.checksum)throw Error('Invalid compound snapshot');
  const seen=new Set(),start=Math.floor((d.head+28800)/DAY)*DAY-28800-6*DAY;
  const rows=d.events.map(([h,tx,amount])=>{
    const ts=d.head-(d.block-h);
    if(!Number.isSafeInteger(h)||h<1||h>d.block||ts<start||!hash(tx)||seen.has(tx)||
       typeof amount!=='string'||!/^[1-9][0-9]{0,77}$/.test(amount))throw Error('Invalid saved compound');
    seen.add(tx);
    return {h,hash:tx,raw:BigInt(amount),ts,date:date(ts)};
  });
  return {head:d.head,block:d.block,hash:d.hash,prices:d.prices,rates:d.rates,rows};
}

function reader(host,fetcher,deadline,span,groups,batchLogs){
  let seq=0,next=0;
  const query=(method,params)=>({jsonrpc:'2.0',id:++seq,method,params});
  async function send(body){
    const left=deadline-Date.now();
    if(left<=0)throw Error('Compound reading deadline');
    const res=await fetcher('https://'+host,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(Math.min(3800,left))});
    if(!res.ok||res.redirected)throw Error('Katana unavailable');
    const payload=await res.json(),batch=Array.isArray(body);
    const requests=batch?body:[body],responses=batch?payload:[payload];
    if(!Array.isArray(responses)||responses.length!==requests.length)throw Error('Incomplete Katana response');
    const byId=new Map(responses.map(r=>[r.id,r]));
    const results=requests.map(q=>{
      const r=byId.get(q.id);
      if(r?.error||r?.result==null)throw Error('Katana read failed');
      return r.result;
    });
    return batch?results:results[0];
  }
  const rpc=(method,params)=>send(query(method,params));
  rpc.maxSpan=span;
  rpc.maxGroups=groups;
  if(batchLogs)rpc.logBatch=async filters=>{
    if(next>Date.now())await new Promise(resolve=>setTimeout(resolve,Math.min(1100,next-Date.now())));
    next=Date.now()+1100;
    return send(filters.map(f=>query('eth_getLogs',[f])));
  };
  return rpc;
}

// No pending I/O crosses Worker invocation boundaries. Store only the
// validated events and daily quotes. A broken checkpoint is never extended.
export async function refreshCompounds(previous,{now=Math.floor(Date.now()/1000),fetcher=publicReadFetch,
    timeout=11800,daySource=katDayReadings}={}){
  const deadline=Date.now()+timeout;
  const archive='rpc.katanarpc.com';
  let state,progress,changed=false;
  for(const [host,span,groups,batch] of [[archive,7*DAY,1,true],['747474.rpc.thirdweb.com',1000,7,true],
      ['katana.drpc.org',100,5,false],[archive,7*DAY,1,false]]){
    if(Date.now()>=deadline)break;
    const stats=publicReadStats();
    if(stats&&stats.limit-stats.used<8)break;
    if(host!==archive&&(!previous||changed||now-previous.head>DAY))continue;
    if(progress&&host!==archive)continue;
    const rpc=reader(host,fetcher,deadline,span,groups,batch);
    try{
      const next=await readCompounds(rpc,now,changed?null:previous);
      if(!next.partial){state=next;break;}
      // Give the full archive a second try with individual requests.
      progress=next;
    }catch(error){
      if(error.message==='Compound checkpoint changed')changed=true;
      if(error.budgetExhausted)break;
    }
  }
  if(!state&&!changed)state=progress;
  if(!state){
    if(previous&&!changed&&now-previous.head<=DAY)return {...previous,saved:true};
    throw Error('Compounding history unavailable');
  }
  // Only a closing quote recorded AFTER that day ended is final.
  const closes=new Map(),closedRates=new Map();
  if(previous&&!changed)previous.prices.forEach((p,i)=>{if(i)closes.set(date(previous.head-i*DAY),p);});
  if(previous&&!changed)previous.rates?.forEach((r,i)=>{if(i)closedRates.set(date(previous.head-i*DAY),r);});
  const quotes=await Promise.resolve().then(()=>daySource(state,fetcher,closes,closedRates)).catch(()=>null);
  const prices=Array.from({length:7},(_,i)=>{
    const p=quotes?.prices?.[i];
    return Number.isFinite(p)&&p>0?p:i?closes.get(date(state.head-i*DAY))??null:null;
  });
  const freshRates=validAvkatRates(quotes?.rates)?quotes.rates:null;
  const rates=Array.from({length:8},(_,i)=>freshRates?.[i]??(i?closedRates.get(date(state.head-i*DAY))??null:null));
  return {...state,prices,rates};
}

const cached=createLiveCache({ttlMs:220000,maxEntries:4,complete:v=>!v.saved&&v.rates?.every(Boolean)&&v.days.every(d=>Number.isFinite(d.usd))});
let recent;
export async function liveCompounds({origin,snapshotFetch,edge=globalThis.caches?.default}){
  return cached(origin,async()=>{
    const now=Math.floor(Date.now()/1000),key=new Request(origin+'/api/internal/avkat-events-v1');
    let prior=recent;
    const take=packed=>{
      const entry=unpackCompounds(packed,now);
      if(!prior||prior.block<entry.block)prior=entry;
    };
    if(edge)try{const hit=await edge.match(key);if(hit)take(await hit.json());}catch{}
    if(snapshotFetch&&(!prior||now-prior.head>1000)){
      try{take(await fetchJSON(origin+'/avkat-events.json',{fetcher:snapshotFetch,timeoutMs:1400}));}catch{}
    }
    const state=await refreshCompounds(prior,{now});
    if(!state.saved&&(!recent||state.block>=recent.block)){
      recent=state;
      if(edge)try{
        await edge.put(key,Response.json(packCompounds(state),{headers:{'cache-control':'public, max-age=86400'}}));
      }catch{/* The current verified results stand even if cache storage fails. */}
    }
    const stats=publicReadStats();
    const canEnrich=!state.saved&&!state.partial&&(!stats||stats.limit-stats.used>=12);
    const view=await summarizeCompounds(state,{priceSource:()=>state.prices,timeout:4500,includeMcp:canEnrich});
    return state.saved||state.partial?{...view,saved:true}:view;
  });
}
