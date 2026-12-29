/* Closed transport. Exercise only the reviewed Katana reference & transaction tools. */
import assert from 'node:assert/strict';
import {katDayReadings,ONE_AVKAT,readCompounds,dailyCompounds,VAULT,STRATEGY,COMPOUND,LOCK,TRANSFER,DEPOSIT} from '../api/_avkat-compounds.mjs';
import {compoundTotals,avkatIncrement,validCompounds,KAT,ESCROW} from '../vkat-core.mjs';
import {probe} from './verify-cloudflare.mjs';
const at=Date.parse('2026-12-27T16:00:10Z')/1000,end=50000000,hex=n=>'0x'+n.toString(16);
const word=n=>n.toString(16).padStart(64,'0'),unit=10n**18n;
const vault=[],strategy=[],byHash=new Map();
for(const [i,delta] of [3,10,11,86411,3*86400+200].entries()){
 const hash='0x'+word(i+2),amount=BigInt(i+1)*unit,block=end-delta;
 const l={blockNumber:hex(block),blockHash:'0x'+word(block),logIndex:'0x8',transactionHash:hash,
   address:VAULT,topics:[COMPOUND],data:'0x'+word(amount),blockTimestamp:hex(at-delta)};
 vault.push(l);byHash.set(hash,l);
 strategy.push({...l,address:STRATEGY,logIndex:'0x7',topics:[LOCK,'0x'+'0'.repeat(24)+VAULT.slice(2)],data:'0x'+word(i)+word(amount)});
}
const transfers=vault.map(l=>({...l,address:KAT,logIndex:'0x4',topics:[TRANSFER,
 '0x'+word(STRATEGY.slice(2)),'0x'+word(ESCROW.slice(2))]}));
const deposits=[];
const rpc=async(m,[x])=>{
 if(m==='eth_chainId')return hex(747474);
 if(m==='eth_blockNumber')return hex(end+30);
 if(m==='eth_getBlockByNumber')return {number:x,hash:'0x'+word(Number(x)),timestamp:hex(at+Number(x)-end)};
 if(m==='eth_getLogs'){
   if(x.topics[0]===DEPOSIT)return deposits;
   if(x.address===KAT)return transfers;
   return x.address===VAULT?[...vault,vault[0]]:strategy;
 }
 throw Error('Unexpected RPC');
};
let calls=0;
const client=(wrong=false)=>async(url,opts)=>{
 assert.equal(url,'https://mcp.katana.network/mcp');
 assert.equal(opts.redirect,'manual');
 const {id,method,params}=JSON.parse(opts.body);
 const reply=result=>Response.json({jsonrpc:'2.0',id,result});
 if(method==='initialize')return reply({protocolVersion:'2025-06-18',capabilities:{tools:{}}});
 if(method==='notifications/initialized')return new Response(null,{status:202});
 if(method==='tools/list')return reply({tools:['get_contract_reference','tx_lookup','build_kat_stake'].map(name=>({
   name,inputSchema:{type:'object',required:name==='tx_lookup'?['txHash']:[]}}))});
 assert.equal(method,'tools/call');
 const respond=o=>reply({content:[{type:'text',text:JSON.stringify(o)}]});
 if(params.name==='get_contract_reference'){
  assert.deepEqual(params.arguments,{});
  return respond({kat:{avKatVault:VAULT,compoundStrategy:STRATEGY}});
 }
 assert.equal(params.name,'tx_lookup');
 const l=byHash.get(params.arguments.txHash);
 assert.deepEqual(params.arguments,{txHash:l.transactionHash,network:'mainnet'});calls++;
 const blockNumber=String(Number(l.blockNumber));
 return respond({hash:l.transactionHash,to:VAULT,network:'mainnet',status:'success',blockNumber,
  receipt:{blockNumber},input:{data:'0xf14faf6f'+(wrong?word(999):l.data.slice(2))}});
};
const point={head:at,block:end};
const slot=scale=>'0x'+word((1n<<96n)*BigInt(scale))+'0'.repeat(384);
const callsBySource=[];
assert.equal(ONE_AVKAT,'0x07a2d13a'+word(unit));
const rate=i=>unit+BigInt(7-i)*unit/10000n;
const {prices,rates}=await katDayReadings(point,async(url,opts)=>{
  const batch=JSON.parse(opts.body);
  callsBySource.push(batch.map(c=>c.id));
  assert.equal(batch[0].method,'eth_chainId');
  assert.equal(opts.redirect,'manual');
  for(const {id,method,params} of batch.slice(1)){
    assert.equal(method,'eth_call');
    const i=id<8?id-1:id-8;
    if(id>=8)assert.deepEqual(params[0],{to:VAULT,data:ONE_AVKAT});
    else assert.equal(params[0].data,'0x3850c7bd');
    assert.equal(params[1],hex(i===0?end:end-11-(i-1)*86400),'Reads the close at 23:59:59 MYT');
  }
  return Response.json(batch.map(({id})=>({id,result:id===0?hex(747474):
    id>=8?'0x'+word(rate(id-8)):id===2&&callsBySource.length===1?'0x':slot(id===1?1000000:500000)})).reverse());
});
assert.deepEqual(callsBySource,[[0,1,8,2,9],[0,3,10,4,11],[0,5,12,6,13],[0,7,14,15],[0,2]],'Retry missing quotes only');
assert.deepEqual(prices,[1,4,4,4,4,4,4],'Match prices to days by request ID');
assert.deepEqual(rates,Array.from({length:8},(_,i)=>String(rate(i))));
assert.deepEqual(avkatIncrement(rates,6),{amount:.0001,percent:.01},'The oldest date has a preceding close');
assert.deepEqual(avkatIncrement(rates,0,7),{amount:.0007,percent:.07},'Use the opening rate as denominator for the whole week');
assert.deepEqual(avkatIncrement([String(unit/2n),...rates.slice(1)],0,7),{amount:-.5,percent:-50});
assert.deepEqual(avkatIncrement(Array(8).fill(String(unit)),1),{amount:0,percent:0});
assert.equal(avkatIncrement([String(rate(1)+1n),...rates.slice(1)],0).amount,1e-18);
assert.equal(avkatIncrement(undefined,0),null);
const gap=rates.with(2,null);
assert.equal(avkatIncrement(gap,1),null);
assert.equal(avkatIncrement(gap,2),null);
assert.deepEqual(avkatIncrement(gap,3),avkatIncrement(rates,3));
for(const bad of [
  [{id:0,result:hex(1)},{id:1,result:slot(1000000)}],
  [{id:0,result:hex(747474)},{id:1,result:slot(0)}],
  [{id:0,result:hex(747474)},{id:1,result:slot(1)},{id:1,result:slot(2)}],
]){
  assert.deepEqual(await katDayReadings(point,async()=>Response.json(bad)),{prices:Array(7).fill(null),rates:Array(8).fill(null)});
}
const cache=new Map(),read=async(fetcher=client())=>dailyCompounds({rpc,cache,now:at,fetcher,
 priceSource:async anchor=>{assert.deepEqual(anchor,point);return prices;}});
const sample=await read();
assert.equal(validCompounds(sample,at*1000),true);
assert.equal(validCompounds(sample,(at+901)*1000),false);
assert.deepEqual(sample.days[0],{date:'2026-12-28',kat:3,usd:3,count:2,mcp:2});
assert.equal(sample.days[1].kat,3,'One second before midnight is the previous day');
assert.equal(sample.days[2].kat,4);
assert.equal(sample.days[3].kat,0);
assert.equal(sample.days[1].usd,12);
assert.equal(sample.days[3].usd,0);
assert.deepEqual(compoundTotals(sample.days),{kat:15,usd:51},'Sum each day at its own price');
const outage=await dailyCompounds({rpc,cache,now:at,fetcher:client(),priceSource:async()=>{throw Error('no quotes');}});
assert.equal(validCompounds(outage,at*1000),true);
assert.deepEqual(compoundTotals(outage.days),{kat:15,usd:null},'Show amounts through a price outage');
assert.equal(outage.days[0].usd,null);
assert.equal(validCompounds({...sample,days:sample.days.map(d=>({...d,usd:-1}))},at*1000),false);
assert.equal(compoundTotals(sample.days.map((d,i)=>i===2?{...d,usd:null}:d)).usd,null,'Never present a partial USD total');

assert.equal(calls,5);
assert.deepEqual(await read(),sample);assert.equal(calls,5,'Re-use only matching hashes and raw amounts');
cache.clear();
const mismatch=await read(client(true));
assert.equal(mismatch.days[0].mcp,0,'A wrong transaction amount is never credited to MCP');
assert.equal(mismatch.days[0].kat,3);
assert.deepEqual(await read(async()=>new Response(null,{status:429})),mismatch);
assert.deepEqual(await read(async()=>Response.redirect('https://example.org')),mismatch);
await assert.rejects(readCompounds(rpc,at+360),/Stale/);
const last=strategy.pop();
await assert.rejects(readCompounds(rpc,at),/Unmatched/);
strategy.push(last);
const removed=vault.pop();
await assert.rejects(readCompounds(rpc,at),/Missing vault event/);
deposits.push({...removed,topics:[DEPOSIT,'0x'+word(1),'0x'+word(2)],data:removed.data+word(5)});
assert.equal((await readCompounds(rpc,at)).rows.length,4,'Deposits are excluded');
deposits.pop();vault.push(removed);
const original=transfers[1].data;
transfers[1].data='0x'+word(1);
await assert.rejects(readCompounds(rpc,at),/Unmatched/);
transfers[1].data=original;
vault[0].removed=true;
await assert.rejects(readCompounds(rpc,at),/Malformed/);vault[0].removed=false;
vault.push({...vault[0],data:'0x'+word(2)});
await assert.rejects(readCompounds(rpc,at),/Conflicting/);vault.pop();
const now=Math.floor(Date.now()/1000);
const current={...sample,rates,at:now,days:sample.days.map((d,i)=>({...d,date:new Date((now+28800-i*86400)*1000).toISOString().slice(0,10)}))};
for(const invalid of [rates.slice(1),rates.with(0,'0'),rates.with(1,'1.9'),rates.with(2,String(1n<<256n))]){
 assert.equal(validCompounds({...current,rates:invalid}),false);
}
for(const incomplete of [{...current,rates:gap},{...current,rates:undefined},{...current,saved:true},{...current,days:current.days.map(d=>({...d,usd:null}))}]){
 const check=await probe('/api/vkat?view=compounding',{fetcher:async()=>Response.json(incomplete)});
 assert.equal(check.ok,false,'A saved or incomplete view cannot pass live verification');
}
const result=await probe('/api/vkat?view=compounding',{fetcher:async()=>Response.json(current)});
assert.equal(result.ok,true);assert.equal(result.mcpMatches,5);assert.equal(result.compoundDays,7);assert.equal(result.ratioDays,7);
assert.equal(validCompounds({...current,days:current.days.slice(1)}),false);
assert.equal(validCompounds({...current,days:current.days.map(d=>({...d,mcp:d.count+1}))}),false);
console.log('Daily avKAT compounds, MYT boundaries, Katana MCP reads, duplicates, outage and mismatch checks passed.');
