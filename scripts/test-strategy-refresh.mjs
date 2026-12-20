/* Closed Katana responses. Exercise grouped reads and the exact overlap
   between a saved hourly checkpoint and the pinned daily swap interval. */
import assert from 'node:assert/strict';
import {FEE_POOLS,addRecentRanges,poolSwaps} from '../api/strategy.mjs';
import {SWAP_TOPIC} from '../strategy-core.mjs';
const now=1800000000,head=200000,from=head-86399;
const pools=FEE_POOLS.slice(0,3).map(p=>({...p,block:head,tick:10}));
const [a,b,c]=pools.map(p=>p.pool);
const log=(address,n,tick)=>({address,blockNumber:n,logIndex:0,topics:[SWAP_TOPIC],
 blockTimestamp:now-(head-n),data:'0x'+'0'.repeat(256)+BigInt.asUintN(256,BigInt(tick)).toString(16).padStart(64,'0')});
let calls=0;
const result=await poolSwaps([a,b,c],from,head,async(addresses,start,end)=>{
 calls++;assert.deepEqual(addresses,[a,b,c]);assert.equal(start,from);assert.equal(end,head);
 return [log(a,head-3,-30),log(a,head-2,11),log(b,head,42)];
});
assert.equal(calls,1);
assert.deepEqual(result.get(c),[]);
const ranges={pools:Object.fromEntries([a,b,c].map(pool=>[pool,{last_block:head-3,hours:[],recorded_from:now-31*86400}]))};
const day=new Map([...result].map(([pool,logs])=>[pool,{from,head,logs}]));
const notes=[];
await addRecentRanges(pools,ranges,now,notes,day);
assert.deepEqual(notes,[]);
assert.equal(pools[0].recent[7].swaps,1,'Already recorded boundary swaps are excluded');
assert.equal(pools[0].recent[7].lowTick,10);
assert.equal(pools[1].recent[30].highTick,42);
assert.equal(pools[2].recent[30].swaps,0);
assert.ok(pools.every(p=>p.recent[30].complete));
day.get(a).logs[1].blockTimestamp=null;
await addRecentRanges(pools,ranges,now,notes,day);
assert.equal(pools[0].recent,null);
assert.ok(notes.length&&pools[1].recent[30].complete,'One corrupt interval leaves other verified ranges intact');
calls=0;
const limited=await poolSwaps([a,b,c],from,head,async()=>{calls++;throw Error('HTTP 429');});
assert.equal(limited.size,0);assert.equal(calls,1,'A rate limit never fans out into individual retries');
const split=await poolSwaps([a,b],from,head,async pool=>{
 if(Array.isArray(pool))throw Error('Array filter unsupported');
 if(pool===a)return [log(b,head,22)];
 return [log(b,head,44)];
});
assert.equal(split.has(a),false,'Wrong-pool data cannot certify a fee reading');
assert.equal(split.get(b).length,1);
const duplicate=log(a,head,-3);
assert.equal((await poolSwaps([a],from,head,async()=>[duplicate,duplicate])).size,0);
console.log('Strategy grouped swap proof, pinned ranges, checkpoint overlap and independent failures passed.');

// Exercise the actual optional endpoint, isolated from all pool and asset I/O.
const {default:strategy}=await import('../api/strategy.mjs');
const fetchBefore=globalThis.fetch;
try{
 const markets=['KAT-USD','ETH-USD','BTC-USD'].map(market=>({market,status:'active',takerFeeRate:.00019,makerFeeRate:.00005,
   initialMarginFraction:.1,maintenanceMarginFraction:.01,minimumPositionSize:.001,stepSize:.0001,indexPrice:5,
   nextFundingTime:now*1000,currentFundingRate:.0001}));
 let gas=true,reads=0;
 globalThis.fetch=async input=>{
   const url=new URL(input);
   assert.equal(url.origin,'https://api-perps.katana.network');reads++;
   if(url.pathname.endsWith('/markets'))return Response.json(markets);
   if(url.pathname.endsWith('/gasFees'))return Response.json(gas?{withdrawal:{'katana.katana':.05}}:{});
   if(url.pathname.endsWith('/fundingRates'))return Response.json([{fundingRate:.0001,time:now*1000}]);
   assert.equal(url.pathname,'/v1/orderbook');
   return Response.json({markPrice:5,bids:[[4.99,100]],asks:[[5.01,100]]});
 };
 async function hedge(){
   const res={headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},end(s){this.data=JSON.parse(s);}};
   await strategy({query:{view:'hedge'}},res);
   assert.equal(res.code,200);return res;
 }
 const complete=await hedge();
 assert.equal(reads,8);assert.equal(complete.data.complete,true);
 assert.equal(complete.data.available.length,3);
 gas=false;
 const incomplete=await hedge();
 assert.equal(incomplete.data.complete,false);
 assert.equal(incomplete.data.perps.withdraw_fee,null);
 assert.equal(incomplete.headers['cache-control'],'no-store');
 console.log('Independent hedge read, verified fees and missing-source handling passed.');
}finally{globalThis.fetch=fetchBefore;}
