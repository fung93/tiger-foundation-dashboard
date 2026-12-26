import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {handleUniTrades} from '../api/_uni-trades.mjs';
import {advanceUniTradeFeed,emptyUniTradeBook,uniTradeFeedView,validUniTradeBook,readAvailableUniTradeView} from '../api/_uni-trades.mjs';
import {validUniTradeFeed,savedUniTradeFeed,mergeUniTradeFeeds} from '../uni-history.mjs';
import {UNI_CHAINS} from '../api/_uni-config.mjs';
import {uniTradeFixture,H,hex} from './fixtures/uni-trades.mjs';
import {uniStrategyReview} from './fixtures/uni-strategy-review.mjs';
import {scanUniFlows} from '../api/_uni-flow-reader.mjs';
let n=0;const eq=(a,b,m)=>{assert.deepEqual(a,b,m);n++;},ok=(v,m)=>{assert.ok(v,m);n++;},fx={base:uniTradeFixture('base'),bnb:uniTradeFixture('bnb',{entries:[]})},now=()=>fx.base.now*1000;
function source(){const book=emptyUniTradeBook();for(const [key,f]of Object.entries(fx))book.chains[key]={chainId:f.chain.id,uni:f.chain.uni.address,startBlock:f.head-100,cursor:f.head-60,cursorHash:H(f.head-60),head:f.head-60,ts:f.now-120,recentStart:f.head-100,recentCursor:f.head-60,recentHash:H(f.head-60),recentOpeningUni:{combined:'0'}};return book;}
const original=source(),frozen=structuredClone(original),result=await advanceUniTradeFeed(original,{rpcFactory:c=>fx[c.key].rpc,now});
eq(original,frozen,'The fast view never mutates the committed ledger');eq(result.complete,true,'Both recent UNI transfer intervals reach a verified head');eq(result.book.trades.length,2,'A direct UNI interval finds verified buys and sells');validUniTradeBook(result.book);n++;
for(const key of ['base','bnb']){eq(result.book.chains[key].cursor,original.chains[key].cursor,'Wallet-wide sender checkpoints remain independent');eq(result.book.chains[key].recentOpeningUni,original.chains[key].recentOpeningUni,'Skipping wallet valuation does not invent inventory coverage');}
ok(Object.values(fx).every(f=>f.calls.every(c=>!['eth_getTransactionCount','eth_getCode'].includes(c.method))),'The table never searches unrelated wallet transactions');
ok(Object.values(fx).every(f=>f.calls.filter(c=>c.method==='eth_call').every(c=>c.params[0].to!==f.chain.uni.address)),'Current balance and quote discovery do not delay trade discovery');
const view=uniTradeFeedView(result);ok(validUniTradeFeed(view),'The lightweight response has the complete table contract');eq(view.historyComplete,false,'Recent success cannot claim an archive backfill is complete');
const scoped=await advanceUniTradeFeed(source(),{onlyChains:['base'],now,rpcFactory:c=>{assert.equal(c.key,'base','A scoped invocation never reads the other chain');return fx.base.rpc;}});
eq(scoped.complete,true,'A single-network scan completes independently');
eq(scoped.book.chains.bnb,original.chains.bnb,'The other network checkpoint remains byte-for-byte unchanged');
const scopedView=uniTradeFeedView(scoped);eq(scopedView.scope,['base'],'The response declares its exact verified network scope');
ok(validUniTradeFeed(scopedView),'Scoped coverage preserves the original table contract');
const mergedScope=mergeUniTradeFeeds(view,scopedView);eq(mergedScope.coverage.bnb,view.coverage.bnb,'A Base response cannot erase a verified BNB reading');
eq(mergedScope.complete,true,'Independent current network readings combine without claiming an unperformed check');
eq(Object.keys(view.trades[0]).sort(),['id','chain','side','ts','uni','usd','price','verified'].sort(),'The visible response omits gas, routes, full receipts and settlement calculations');
const bytes=Buffer.byteLength(JSON.stringify(view)),fullBytes=Buffer.byteLength(JSON.stringify({...result,book:result.book,trades:result.book.trades,flows:result.book.flows}));ok(bytes<fullBytes*.6,'The small table response is less than 60% of the legacy full view');
const repeated=await advanceUniTradeFeed(result.book,{rpcFactory:c=>fx[c.key].rpc,now});eq(repeated.book.trades,result.book.trades,'Polling never duplicates or reprices a fill');
// Both cursors are already past the trade. No new Transfer is needed.
const unpriced=structuredClone(result.book),pending=unpriced.trades[0];
Object.assign(pending,{verified:false,usd:null,price:null,note:'Swap verification pending'});
const proofOptions={now,onlyChains:['base'],rpcFactory:()=>fx.base.rpc};
const restored=await advanceUniTradeFeed(unpriced,proofOptions);
eq(restored.book.trades,result.book.trades,'A retry recovers the exact original receipt cost, once');
eq(unpriced.trades[0].usd,null,'The saved ledger is never edited by a web read');
for(const field of ['raw','owner','ts','blockHash','quote']){
 const changed=structuredClone(unpriced),row=changed.trades[0];
 if(field==='raw'){row.raw=(BigInt(row.raw)+10n**18n).toString();row.uni++;}
 if(field==='owner')row.owner=changed.wallets[1];
 if(field==='ts')row.ts--;
 if(field==='blockHash')row.blockHash=H(99);
 if(field==='quote')row.quote[0].raw='-1';
 const conflict=await advanceUniTradeFeed(changed,proofOptions);
 eq(conflict.book.trades[0].usd,null,'A mismatched '+field+' keeps cost unavailable');
 eq(conflict.complete,false,'A pending cost cannot be reported as complete');
 eq(conflict.book.trades[1],result.book.trades[1],'A failed proof cannot change another execution');
}
const failed=await advanceUniTradeFeed(source(),{rpcFactory:c=>c.key==='bnb'?async()=>{throw Error('BNB offline');}:fx.base.rpc,now});
eq(failed.complete,false,'One failed network is not marked live');eq(failed.book.trades.length,2,'BNB failure does not hide verified Base buys');ok(failed.checked.base&&!failed.checked.bnb&&failed.errors.bnb,'Current coverage and errors are per network');
let heads=0,release;const gate=new Promise(r=>{release=r;});
const parallel=await Promise.race([advanceUniTradeFeed(source(),{now,rpcFactory:c=>async(method,params)=>{if(method==='eth_getBlockByNumber'&&params[0]==='latest'){if(++heads===2)release();await gate;}return fx[c.key].rpc(method,params);}}),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Chains were not started together')),1000);timer.unref();})]);
eq(heads,2,'Both chain head requests entered the shared barrier');
eq(parallel.complete,true,'Both chains start concurrently');
const missing=await advanceUniTradeFeed(source(),{now,rpcFactory:c=>async(method,params)=>method==='eth_getTransactionReceipt'&&c.key==='base'?null:fx[c.key].rpc(method,params)});
eq(missing.book.chains.base.recentCursor,original.chains.base.recentCursor,'An unavailable receipt cannot advance the interval');eq(missing.book.trades.length,0,'Unproven fills remain retryable');
const reorgSource=source();reorgSource.chains.base.recentHash=H(5);const reorg=await advanceUniTradeFeed(reorgSource,{rpcFactory:c=>fx[c.key].rpc,now});ok(reorg.errors.base?.includes('checkpoint changed'),'A reorg keeps the last verified cursor');
const stale=await advanceUniTradeFeed(source(),{rpcFactory:c=>fx[c.key].rpc,now:()=>now()+600000});eq(stale.complete,false,'An old head cannot claim the history was just checked');
const behind=source();behind.chains.base.head=fx.base.head+1;const lag=await advanceUniTradeFeed(behind,{rpcFactory:c=>fx[c.key].rpc,now});ok(lag.errors.base?.includes('behind'),'A lagging provider cannot roll the checkpoint back');
const bounded=source();bounded.chains.base.recentStart=1;bounded.chains.base.recentCursor=0;bounded.chains.base.recentHash=null;
const prefix=await advanceUniTradeFeed(bounded,{rpcFactory:c=>fx[c.key].rpc,now,maxRecentWindows:1});eq(prefix.book.chains.base.recentCursor,5000,'A live cold start advances a small verified prefix without a broad log query');eq(prefix.checked.base,undefined,'A partial prefix does not claim current coverage');
const capped={...bounded,chains:structuredClone(bounded.chains)};
const limitBatch=async(chain,filters)=>{
 if(filters.some(f=>Number(BigInt(f.toBlock)-BigInt(f.fromBlock))>=12500))throw Error('log range exceeded');
 return Promise.all(filters.map(f=>fx[chain.key].rpc('eth_getLogs',[f])));
};
const over=await advanceUniTradeFeed(capped,{windowSizes:{base:50000,bnb:50000},rpcFactory:c=>fx[c.key].rpc,readTransferBatch:limitBatch,now});
eq(over.book.chains.base.recentCursor,0,'A rejected interval leaves the cursor untouched');
eq(over.nextWindowSizes.base,12500,'The next check reduces its oversized log interval');
const smaller=await advanceUniTradeFeed(over.book,{windowSizes:over.nextWindowSizes,rpcFactory:c=>fx[c.key].rpc,readTransferBatch:limitBatch,now});
eq(smaller.book.chains.base.recentCursor,50000,'Retry verifies a bounded contiguous prefix under the provider cap');
eq(smaller.nextWindowSizes.base,25000,'Retry widens after progress so a temporary outage cannot leave a tiny scan rate');
eq(smaller.checked.base,undefined,'A smaller successful prefix cannot claim full coverage');
const recovered=await advanceUniTradeFeed(missing.book,{rpcFactory:c=>fx[c.key].rpc,now});eq(recovered.book.trades,result.book.trades,'Receipt recovery finds each actual execution once');
const backlog=source();backlog.chains.bnb.recentStart=1;backlog.chains.bnb.recentCursor=0;backlog.chains.bnb.recentHash=null;
let transferWindows=0;
await assert.rejects(()=>scanUniFlows(backlog,UNI_CHAINS.bnb,fx.bnb.rpc,{number:100000,hash:H(100000)},
 {recent:true,verifyInventory:false,maxWindows:2,readBatch:async filters=>{
  eq(filters.length,2,'BNB backlogs read one complete inbound/outbound window before requesting the next');
  if(++transferWindows===2)throw Error('Controlled later-window outage');return filters.map(()=>[]);
 }}),/later-window outage/);n++;
eq(backlog.chains.bnb.recentCursor,50000,'A slow later BNB batch cannot discard the already verified first interval');
eq(backlog.chains.bnb.recentHash,H(50000),'The retained BNB prefix keeps its verified source block hash');
const saved=savedUniTradeFeed({...result.book,lastAttempt:fx.base.now,historyComplete:false});ok(validUniTradeFeed(saved),'The saved book can paint confirmed rows immediately');eq(saved.complete,false,'A saved response never claims a new live check');
const partial=uniTradeFeedView(failed),merged=mergeUniTradeFeeds(saved,partial);eq(merged.trades.length,2,'Partial current coverage retains confirmed saved trades');eq(merged.coverage.bnb.current,false,'Merging rows does not turn failed coverage into success');
const lostCheck=structuredClone(partial);lostCheck.coverage.bnb.checkedAt=null;
eq(mergeUniTradeFeeds(saved,lostCheck).coverage.bnb.checkedAt,saved.coverage.bnb.checkedAt,'A partial response retains the original verified check time');
const conflict=structuredClone(partial);conflict.trades[0].usd+=1;conflict.trades[0].price=conflict.trades[0].usd/conflict.trades[0].uni;assert.throws(()=>mergeUniTradeFeeds(saved,conflict),/execution changed/);n++;
const noCost=structuredClone(partial);noCost.trades[0].verified=false;noCost.trades[0].usd=null;noCost.trades[0].price=null;
eq(mergeUniTradeFeeds(saved,noCost).trades,saved.trades,'A weaker response cannot erase verified costs');
for(const alter of [v=>v.trades.push(v.trades[0]),v=>v.trades[0].uni=-1,v=>v.trades[0].price=999,v=>v.coverage.bnb.current=false,v=>v.book.wallets[1]=v.book.wallets[0]]){const bad=structuredClone(view);alter(bad);ok(!validUniTradeFeed(bad),'Malformed or dishonest responses are rejected');}
for(const scenario of ['open','closed','reuse','topup','pending','partial'])ok(validUniTradeFeed(uniStrategyReview(scenario).history),'Local accounting examples use the same minimal history contract');
const readSaved=async()=>invalid?{version:99}:book;
const handler=(req,res)=>handleUniTrades(req,res,readSaved);
const originalFetch=globalThis.fetch,originalNow=Date.now;let reads=0,broken=false,book=source(),invalid=false;
const response=()=>({headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.statusCode=code;return this;},end(value){this.body=value?JSON.parse(value):undefined;return this;}});
try{
 Date.now=now;globalThis.fetch=async(url,options)=>{assert.notEqual(new URL(url).pathname,'/uni-trades.json','History and strategy use the local ledger');
  reads++;if(broken)throw Error('Source offline');const c=Object.values(UNI_CHAINS).find(c=>c.rpcs.includes(url));if(!c)throw Error('Unexpected source');const q=JSON.parse(options.body);
  return Response.json(Array.isArray(q)?await Promise.all(q.map(async r=>({id:r.id,result:await fx[c.key].rpc(r.method,r.params)}))):{id:q.id,result:await fx[c.key].rpc(q.method,q.params)});};
 const req=host=>({method:'GET',query:{view:'history'},headers:{host}}),a=response(),b=response();await Promise.all([handler(req('feed.invalid'),a),handler(req('feed.invalid'),b)]);
 eq(a.statusCode,200,'History uses the existing public read-only endpoint');eq(a.body,b.body,'Concurrent visitors share one history check');ok(a.headers['cache-control'].includes('s-maxage=3')&&!a.headers['cache-control'].includes('stale-while-revalidate'),'A brief cache cannot serve old history as a new check');
 const before=reads;const cached=response();await handler(req('feed.invalid'),cached);eq(reads,before,'A complete history is briefly reused');
 const available=await readAvailableUniTradeView('https://feed.invalid',readSaved);eq(available.trades.length,2,'The separate strategy reader can reuse newly verified raw fills');eq(reads,before,'Strategy reuse performs no extra chain scan');
 broken=true;book=result.book;const outage=response();await handler(req('retry-feed.invalid'),outage);eq(outage.body.trades.length,2,'An outage still returns confirmed saved fills');eq(outage.headers['cache-control'],'no-store','Failed checks cannot be cached as live');
 broken=false;const retry=response();await handler(req('retry-feed.invalid'),retry);eq(retry.body.complete,true,'An outage recovers on the next request');
 const scopedReq={...req('scoped-feed.invalid'),query:{view:'history',chain:'base'}},baseOnly=response();
 await handler(scopedReq,baseOnly);eq(baseOnly.body.scope,['base'],'The existing history endpoint accepts a fixed network scope');
 eq(baseOnly.body.coverage.base.current,true,'The scoped HTTP reading reaches its verified head');
 ok(!baseOnly.body.coverage.bnb.current,'An unrequested network is never certified by the response');
 const invalidNetwork=response();await handler({...scopedReq,query:{view:'history',chain:'arbitrary'}},invalidNetwork);eq(invalidNetwork.statusCode,400,'User input cannot select arbitrary RPC networks');
 const other=response();await handler({...scopedReq,query:{view:'history',chain:'bnb'}},other);
 const scopedAvailable=await readAvailableUniTradeView('https://scoped-feed.invalid',readSaved);
 eq(scopedAvailable.trades.length,2,'The other network response retains the previously verified Base fills for strategy accounting');
 const emptyBnb=fx.bnb,previousBook=book;fx.bnb=uniTradeFixture('bnb');book=source();
 const dualBase=response(),dualBnb=response();
 await Promise.all([handler({...req('dual-feed.invalid'),query:{view:'history',chain:'base'}},dualBase),handler({...req('dual-feed.invalid'),query:{view:'history',chain:'bnb'}},dualBnb)]);
 const dual=await readAvailableUniTradeView('https://dual-feed.invalid',readSaved);
 eq(dual.trades.filter(t=>t.chain==='base').length,2,'Concurrent BNB completion preserves the Base receipt proofs');
 eq(dual.trades.filter(t=>t.chain==='bnb').length,2,'Concurrent Base completion preserves the BNB receipt proofs');
 validUniTradeBook(dual.book);n++;
 fx.bnb=emptyBnb;book=previousBook;
 invalid=true;const bad=response();await handler(req('bad-feed.invalid'),bad);eq(bad.statusCode,502,'An invalid saved ledger cannot silently restart history');eq(bad.headers['cache-control'],'no-store','Invalid data cannot enter the edge cache');
}finally{globalThis.fetch=originalFetch;Date.now=originalNow;}
const client=readFileSync(new URL('../uni-trade.js',import.meta.url),'utf8'),worker=readFileSync(new URL('../sw.js',import.meta.url),'utf8');
const page=readFileSync(new URL('../uni-trade.html',import.meta.url),'utf8');
ok(client.includes('view=history&chain=')&&!client.includes('uni-history.mjs')&&!client.includes('tf_uni_trade_feed_v1'),'The Hub refreshes scoped wallet checkpoints without restoring the history table or its browser cache');
ok(!/tradeNetwork|tradeCount|tradeHealth|tradeHistory|historyCoverage|uni-trade-table|Buy \/ sell history/.test(page+client),'The history table and network selector are absent');
ok(!worker.includes('/uni-history.mjs')&&worker.includes('/uni-trade.js?v=235'),'The offline shell loads the current Hub without the history module');
console.log(`UNI lightweight history, accounting preservation, concurrent reads and recovery: ${n} assertions passed; ${bytes} vs ${fullBytes} bytes in fixture.`);
