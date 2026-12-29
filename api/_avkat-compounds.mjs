/* The official Katana MCP publishes the vault reference and individual
   transactions, but no day totals. Index only vault reward events, match
   them to the strategy's lock increase, and obtain amounts from tx_lookup.
   A matching pair of logs also covers older or temporarily unindexed calls. */
import {KATANA_USD_POOLS} from './_katana-config.mjs';
import {KAT,ESCROW} from '../vkat-core.mjs';
import {katanaSession} from './_katana-mcp-client.mjs';
import {publicReadFetch} from './_read-context.mjs';

export const VAULT='0x7231dbacdfc968e07656d12389ab20de82fbfceb';
// ERC-4626 convertToAssets(1 avKAT), identical to the overview card.
export const ONE_AVKAT='0x07a2d13a'+(10n**18n).toString(16).padStart(64,'0');
export const STRATEGY='0x60233d1c150f9c08d886906d597aa79a205b0463';
export const COMPOUND='0xdd3fe1f0a00b953acfb6567525d5bcdf8551462f644833788f6feef92eb338e9';
export const LOCK='0x73a19dd210f1a7f902193214c0ee91dd35ee5b4d920cba8d519eca65a7b488ca';
export const TRANSFER='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const DEPOSIT='0xdcbc1c05240f31ff3ad067ef1ee35ce4997762752e3a095284754544f4c709d7';
const topic=addr=>'0x'+'0'.repeat(24)+addr.slice(2);
const DAY=86400,OFFSET=8*3600,LOOKUPS=8;
const date=ts=>new Date((ts+OFFSET)*1000).toISOString().slice(0,10);
const hex=n=>'0x'+n.toString(16);
const validHash=h=>/^0x[0-9a-f]{64}$/i.test(h);
function number(s){
  const n=Number(s);
  if(!/^0x[0-9a-f]+$/i.test(s)||!Number.isSafeInteger(n))throw Error('Invalid block metadata');
  return n;
}

// One exact MYT week including today so far. The two boundary headers prove
// one-second spacing throughout (Katana block timestamps strictly increase).
export async function readCompounds(rpc,now,previous){
  if(number(await rpc('eth_chainId',[]))!==747474)throw Error('Wrong network');
  const tip=number(await rpc('eth_blockNumber',[]))-30;
  if(previous&&tip<previous.block)throw Error('Source behind checkpoint');
  // When the archive is unavailable, a capped peer can still advance the
  // saved interval. Never describe that older endpoint as a current read.
  const limit=rpc.maxSpan&&rpc.maxGroups?rpc.maxSpan*rpc.maxGroups:7*DAY;
  const end=previous?Math.min(tip,previous.block+limit):tip;
  const partial=end<tip;
  const block=async n=>{
    const b=await rpc('eth_getBlockByNumber',[hex(n),false]);
    if(number(b?.number)!==n||!validHash(b.hash))throw Error('Missing boundary');
    return {ts:number(b.timestamp),hash:b.hash};
  };
  const head=await block(end);
  if(now-head.ts>(partial?DAY:300)||head.ts>now+30)throw Error('Stale block');
  const startTs=Math.floor((head.ts+OFFSET)/DAY)*DAY-OFFSET-6*DAY;
  const start=end-(head.ts-startTs);
  if((await block(start-1)).ts!==startTs-1)throw Error('Unverified day boundary');
  // A saved interval is usable only on the same fork. The old end block
  // proves continuity, even when the newest interval contains no rewards.
  const prior=previous&&previous.block>=start&&previous.block<=end?previous:null;
  if(prior){
    const anchor=await block(prior.block);
    if(anchor.hash!==prior.hash||anchor.ts!==prior.head)throw Error('Compound checkpoint changed');
  }
  const from=prior?prior.block+1:start;
  const logs=(rows,address,topics,fields=topics.length)=>{
    if(!Array.isArray(rows)||rows.length>=1000)throw Error('Incomplete events');
    const seen=new Map();
    for(const l of rows){
      const h=number(l.blockNumber),ts=startTs+h-start;
      if(h<from||h>end||l.address?.toLowerCase()!==address||!validHash(l.transactionHash)||!validHash(l.blockHash)||
        l.removed||l.blockTimestamp!=null&&l.blockTimestamp!=='0x0'&&number(l.blockTimestamp)!==ts||!Array.isArray(l.topics)||
        l.topics.length!==fields||topics.some((t,i)=>l.topics[i]?.toLowerCase()!==t)||
        !(address===KAT||topics[0]===COMPOUND?/^0x[0-9a-f]{64}$/i:/^0x[0-9a-f]{128}$/i).test(l.data))throw Error('Malformed compound log');
      const hash=l.transactionHash.toLowerCase(),key=h+':'+number(l.logIndex);
      const row={hash,h,ts,blockHash:l.blockHash.toLowerCase(),raw:BigInt('0x'+(topics[0]===DEPOSIT?l.data.slice(2,66):l.data.slice(-64)))};
      const old=seen.get(key);
      if(old&&(old.hash!==hash||old.raw!==row.raw||old.blockHash!==row.blockHash))throw Error('Conflicting log');
      seen.set(key,row);
    }
    return [...seen.values()];
  };
  const filters=[[VAULT,[COMPOUND]],[STRATEGY,[LOCK,topic(VAULT)]],
    [KAT,[TRANSFER,topic(STRATEGY),topic(ESCROW)]],[VAULT,[DEPOSIT],3]];
  const groups=filters.map(()=>[]);
  const span=rpc.maxSpan||DAY*7;
  if(end-from+1>span*(rpc.maxGroups||1))throw Error('Compound interval too wide for source');
  for(let a=from;a<=end;a+=span){
    const b=Math.min(a+span-1,end);
    const queries=filters.map(([address,topics])=>({address,topics,fromBlock:hex(a),toBlock:hex(b)}));
    const part=rpc.logBatch?await rpc.logBatch(queries):await Promise.all(queries.map(f=>rpc('eth_getLogs',[f])));
    if(!Array.isArray(part)||part.length!==filters.length)throw Error('Incomplete compound interval');
    for(const [i,filter] of filters.entries()){
      const batch=logs(part[i],...filter);
      if(batch.some(l=>l.h<a||l.h>b))throw Error('Compound outside requested interval');
      groups[i].push(...batch);
    }
  }
  const [vault,locks,transfers,deposits]=groups;
  if((await block(end)).hash!==head.hash)throw Error('Block changed');
  // Every fresh lock must have a matching KAT transfer, and originate in a
  // compound or a user deposit. Converting an existing lock emits a deposit
  // without a new KAT transfer. Never add these deposits to compounded KAT.
  const key=r=>[r.h,r.blockHash,r.hash,r.raw].join('/');
  const tally=list=>{
    const counts=new Map();
    for(const r of list)counts.set(key(r),(counts.get(key(r))||0)+1);
    return counts;
  };
  const held=tally(locks),sent=tally(transfers),funded=tally(deposits);
  if(locks.length!==transfers.length)throw Error('Unmatched strategy transfer');
  const transactions=new Set(),rows=[];
  for(const v of vault){
    if(transactions.has(v.hash)||v.raw<=0n||held.get(key(v))!==1||sent.get(key(v))!==1)
      throw Error('Unmatched compound');
    transactions.add(v.hash);
    rows.push({...v,date:date(v.ts)});
  }
  const compounded=tally(rows);
  for(const [id,n] of held){
    if(sent.get(id)!==n||n>(compounded.get(id)||0)+(funded.get(id)||0))throw Error('Missing vault event');
  }
  if(prior)for(const event of prior.rows){
    if(event.h<start)continue;
    if(transactions.has(event.hash))throw Error('Repeated compound');
    rows.push(event);
  }
  // A blank result from one provider must not turn into a week of invented zeros.
  if(!rows.length)throw Error('No verified compounds');
  return {head:head.ts,block:end,hash:head.hash,partial,rows:rows.sort((a,b)=>b.h-a.h)};
}

const verified=new Map();
function document(result){
  if(result?.isError)throw Error('MCP read failed');
  if(result?.structuredContent)return result.structuredContent;
  if(result?.content?.length!==1||result.content[0].type!=='text')throw Error('MCP format');
  return JSON.parse(result.content[0].text);
}
async function enrich(rows,cache,fetcher,controller){
  let count=0;
  const {catalog,request}=await katanaSession({controller,fetcher,limit:4+LOOKUPS,onRequest:()=>++count});
  const allowed=(name,keys)=>{
    const tools=catalog.tools.filter(t=>t?.name===name),t=tools[0],s=t?.inputSchema;
    return tools.length===1&&s?.type==='object'&&!t.annotations?.destructiveHint&&
      (s.required==null||Array.isArray(s.required)&&s.required.every(k=>keys.includes(k)));
  };
  // Explicitly reviewed, fixed public reads. No owner address or site input
  // can supply a tool, network, contract address or transaction hash.
  if(!allowed('get_contract_reference',[])||!allowed('tx_lookup',['txHash','network']))return;
  const reference=document(await request('tools/call',{name:'get_contract_reference',arguments:{}}));
  if(reference?.kat?.avKatVault?.toLowerCase()!==VAULT||reference.kat.compoundStrategy?.toLowerCase()!==STRATEGY)return;
  // Cover each day before filling the rest. Retain only matched amounts.
  const pending=rows.filter(r=>cache.get(r.hash)!=='indirect'&&cache.get(r.hash)!==r.raw);
  const first=new Map();
  for(const r of pending)if(!first.has(r.date))first.set(r.date,r);
  const picks=[...new Set([...first.values(),...pending])].slice(0,LOOKUPS);
  for(const r of picks){
    const tx=document(await request('tools/call',{name:'tx_lookup',arguments:{txHash:r.hash,network:'mainnet'}}));
    const data=tx?.input?.data;
    if(tx?.network!=='mainnet'||tx.status!=='success'||
      tx.hash?.toLowerCase()!==r.hash||tx.blockNumber!==String(r.h)||tx.receipt?.blockNumber!==String(r.h))continue;
    // A router's input is not a vault amount. Keep the three matching
    // events instead of asking MCP for the same indirect call indefinitely.
    if(tx.to?.toLowerCase()!==VAULT){cache.set(r.hash,'indirect');continue;}
    if(!/^0xf14faf6f[0-9a-f]{64}$/i.test(data))continue;
    const amount=BigInt('0x'+data.slice(10));
    if(amount===r.raw&&!controller.signal.aborted)cache.set(r.hash,amount);
  }
}

// Seven changes need eight observations. The oldest point is the block
// immediately before the first MYT date. A normal refresh only needs two
// calls in one batch, the current exchange rate and the current USD quote.
export async function katDayReadings({head,block},fetcher=publicReadFetch,closed=new Map(),closedRates=new Map()){
  const midnight=Math.floor((head+OFFSET)/DAY)*DAY-OFFSET;
  const rates=[],prices=[],calls=[];
  for(let i=0;i<8;i++){
    const ts=i===0?head:midnight-(i-1)*DAY-1,tag=hex(block-(head-ts));
    rates.push(i?closedRates.get(date(ts))??null:null);
    if(i<7)prices.push(i?closed.get(date(ts))??null:null);
    if(i<7&&prices[i]===null)calls.push({jsonrpc:'2.0',id:i+1,method:'eth_call',
      params:[{to:KATANA_USD_POOLS[KAT],data:'0x3850c7bd'},tag]});
    if(rates[i]===null)calls.push({jsonrpc:'2.0',id:i+8,method:'eth_call',
      params:[{to:VAULT,data:ONE_AVKAT},tag]});
  }
  const chain={jsonrpc:'2.0',id:0,method:'eth_chainId',params:[]};
  const missing=({id})=>id<8?prices[id-1]===null:rates[id-8]===null;
  function accept({id},row){
    const raw=row?.result;
    if(!row||row.id!==id||row.error||typeof raw!=='string')return;
    if(id>=8){
      if(/^0x[0-9a-f]{64}$/i.test(raw)&&BigInt(raw)>0n)rates[id-8]=BigInt(raw).toString();
    }else if(/^0x[0-9a-f]{448}$/i.test(raw)){
      const sqrt=BigInt(raw.slice(0,66));
      if(sqrt<=0n||sqrt>=(1n<<160n))return;
      const ratio=Number(sqrt)/2**96;
      prices[id-1]=1e12/(ratio*ratio);
    }
  }
  for(const host of ['rpc.katanarpc.com','747474.rpc.thirdweb.com','katana.drpc.org']){
    const pending=calls.filter(missing);
    if(!pending.length)break;
    try{
      const signal=AbortSignal.timeout(1800);
      const read=async body=>{
        const res=await fetcher('https://'+host,{method:'POST',redirect:'manual',
          headers:{'content-type':'application/json'},body:JSON.stringify(body),signal});
        if(!res.ok||res.redirected)throw Error('Katana reading unavailable');
        return res.json();
      };
      if(host==='katana.drpc.org'){
        const reply=await read(chain);
        if(reply?.id!==0||reply.error||number(reply.result)!==747474)continue;
        for(const call of pending)accept(call,await read(call));
      }else{
        // Cold starts can exceed public batch limits with all 15 calls.
        for(let i=0;i<pending.length;i+=4){
          const part=pending.slice(i,i+4),result=await read([chain,...part]);
          if(!Array.isArray(result)||result.length>part.length+1)break;
          const replies=new Map(result.map(r=>[r.id,r]));
          if(replies.size!==result.length||replies.get(0)?.error||number(replies.get(0)?.result)!==747474)break;
          for(const call of part)accept(call,replies.get(call.id));
          if(result.some(r=>r.error))break;
        }
      }
    }catch{/* Keep verified observations and retry only missing ones. */}
  }
  return {prices,rates};
}

export async function dailyCompounds({rpc,now=Math.floor(Date.now()/1000),fetcher=publicReadFetch,cache=verified,timeout=8500,priceSource}={}){
  return summarizeCompounds(await readCompounds(rpc,now),{fetcher,cache,timeout,priceSource});
}

export async function summarizeCompounds({head,block,rows,rates},{fetcher=publicReadFetch,cache=verified,timeout=8500,priceSource,includeMcp=true}={}){
  const quotes=Promise.resolve().then(()=>priceSource?.({head,block})).catch(()=>null);
  const active=new Set(rows.map(r=>r.hash));
  for(const key of cache.keys())if(!active.has(key))cache.delete(key);
  if(includeMcp&&rows.some(r=>cache.get(r.hash)!=='indirect'&&cache.get(r.hash)!==r.raw)){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
    try{await enrich(rows,cache,fetcher,controller);}catch{/* Matched chain events remain usable without MCP. */}
    finally{clearTimeout(timer);}
  }
  const prices=await quotes;
  const days=Array.from({length:7},(_,i)=>{
    const key=date(head-i*DAY),events=rows.filter(r=>r.date===key);
    let raw=0n,mcp=0;
    for(const e of events){
      const fromMcp=cache.get(e.hash);
      if(fromMcp===e.raw){raw+=fromMcp;mcp++;}
      else raw+=e.raw;
    }
    const kat=Number(raw)/1e18,price=prices?.[i];
    const usd=kat===0?0:Number.isFinite(price)&&price>0?kat*price:null;
    return {date:key,kat,usd,count:events.length,mcp};
  });
  return {schemaVersion:'avkat-compounds-v1',at:head,days,rates};
}
