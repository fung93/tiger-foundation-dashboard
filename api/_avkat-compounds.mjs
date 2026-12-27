/* The official Katana MCP publishes the vault reference and individual
   transactions, but no day totals. Index only vault reward events, match
   them to the strategy's lock increase, and obtain amounts from tx_lookup.
   A matching pair of logs also covers older or temporarily unindexed calls. */
import {KATANA_USD_POOLS} from './_katana-config.mjs';
import {KAT,ESCROW} from '../vkat-core.mjs';
import {katanaSession} from './_katana-mcp-client.mjs';
import {publicReadFetch} from './_read-context.mjs';
import {createLiveCache} from './_live-cache.mjs';

export const VAULT='0x7231dbacdfc968e07656d12389ab20de82fbfceb';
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
export async function readCompounds(rpc,now){
  if(number(await rpc('eth_chainId',[]))!==747474)throw Error('Wrong network');
  const end=number(await rpc('eth_blockNumber',[]))-30;
  const block=async n=>{
    const b=await rpc('eth_getBlockByNumber',[hex(n),false]);
    if(number(b?.number)!==n||!validHash(b.hash))throw Error('Missing boundary');
    return {ts:number(b.timestamp),hash:b.hash};
  };
  const head=await block(end);
  if(now-head.ts>300||head.ts>now+30)throw Error('Stale block');
  const startTs=Math.floor((head.ts+OFFSET)/DAY)*DAY-OFFSET-6*DAY;
  const start=end-(head.ts-startTs);
  if((await block(start)).ts!==startTs)throw Error('Unverified day boundary');
  const logs=async(address,topics,fields=topics.length)=>{
    const rows=await rpc('eth_getLogs',[{address,topics,fromBlock:hex(start),toBlock:hex(end)}]);
    if(!Array.isArray(rows)||rows.length>=1000)throw Error('Incomplete events');
    const seen=new Map();
    for(const l of rows){
      const h=number(l.blockNumber),ts=startTs+h-start;
      if(h<start||h>end||l.address?.toLowerCase()!==address||!validHash(l.transactionHash)||!validHash(l.blockHash)||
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
  const [vault,locks,transfers,deposits]=await Promise.all([
    logs(VAULT,[COMPOUND]),logs(STRATEGY,[LOCK,topic(VAULT)]),
    logs(KAT,[TRANSFER,topic(STRATEGY),topic(ESCROW)]),logs(VAULT,[DEPOSIT],3)
  ]);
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
  // A blank result from one provider must not turn into a week of invented zeros.
  if(!rows.length)throw Error('No verified compounds');
  return {head:head.ts,block:end,rows:rows.sort((a,b)=>b.h-a.h)};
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

// Read the same vbUSDC/KAT pool as the holdings card. Both boundary
// headers proved one block per second. Yesterday closes one block before
// today's MYT midnight, even if the last compound was hours earlier.
export async function katDayPrices({head,block},fetcher=publicReadFetch){
  const midnight=Math.floor((head+OFFSET)/DAY)*DAY-OFFSET;
  const calls=Array.from({length:7},(_,i)=>{
    const ts=i===0?head:midnight-(i-1)*DAY-1;
    return {jsonrpc:'2.0',id:i+1,method:'eth_call',params:[
      {to:KATANA_USD_POOLS[KAT],data:'0x3850c7bd'},hex(block-(head-ts))]};
  });
  const prices=Array(7).fill(null);
  for(const host of ['rpc.katanarpc.com','747474.rpc.thirdweb.com']){
    const pending=calls.filter(c=>prices[c.id-1]===null);
    if(!pending.length)break;
    try{
      const batch=[{jsonrpc:'2.0',id:0,method:'eth_chainId',params:[]},...pending];
      const res=await fetcher('https://'+host,{method:'POST',redirect:'manual',
        headers:{'content-type':'application/json'},body:JSON.stringify(batch),signal:AbortSignal.timeout(3000)});
      if(!res.ok||res.redirected)continue;
      const result=await res.json();
      if(!Array.isArray(result)||result.length>batch.length)continue;
      const replies=new Map(result.map(r=>[r.id,r]));
      if(replies.size!==result.length||replies.get(0)?.error||number(replies.get(0)?.result)!==747474)continue;
      for(const {id} of pending){
        const row=replies.get(id),raw=row?.result;
        if(row?.error||typeof raw!=='string'||!/^0x[0-9a-f]{448}$/i.test(raw))continue;
        const sqrt=BigInt(raw.slice(0,66));
        if(sqrt<=0n||sqrt>=(1n<<160n))continue;
        const ratio=Number(sqrt)/2**96;
        prices[id-1]=1e12/(ratio*ratio);
      }
    }catch{/* A quote outage must not hide the verified KAT amounts. */}
  }
  return prices;
}

export async function dailyCompounds({rpc,now=Math.floor(Date.now()/1000),fetcher=publicReadFetch,cache=verified,timeout=8500,priceSource}={}){
  const {head,block,rows}=await readCompounds(rpc,now);
  const quotes=Promise.resolve().then(()=>priceSource?.({head,block})).catch(()=>null);
  const active=new Set(rows.map(r=>r.hash));
  for(const key of cache.keys())if(!active.has(key))cache.delete(key);
  if(rows.some(r=>cache.get(r.hash)!=='indirect'&&cache.get(r.hash)!==r.raw)){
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
  return {schemaVersion:'avkat-compounds-v1',at:head,days};
}

const cached=createLiveCache({ttlMs:300000,maxEntries:1});
export function liveCompounds(){
  return cached('mainnet',async()=>{
    const deadline=Date.now()+11000;
    for(const host of ['rpc.katanarpc.com','katana.drpc.org','747474.rpc.thirdweb.com']){
      if(Date.now()>=deadline)break;
      const rpc=async(method,params)=>{
        const res=await publicReadFetch('https://'+host,{method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),redirect:'manual',
          signal:AbortSignal.timeout(Math.max(1,Math.min(4500,deadline-Date.now())))});
        if(!res.ok)throw Error('Katana unavailable');
        const body=await res.json();
        if(body?.id!==1||body.error||body.result==null)throw Error('Katana read failed');
        return body.result;
      };
      try{return await dailyCompounds({rpc,priceSource:katDayPrices});}catch{/* Retry a complete interval on a different provider. */}
    }
    throw Error('Compounding history unavailable');
  });
}
