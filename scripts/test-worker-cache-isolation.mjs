/* A cancelled Worker must not strand another request in its unfinished I/O. */
import assert from 'node:assert/strict';
import {createLiveCache} from '../api/_live-cache.mjs';
import {withPublicReadContext,withReadAllowance,publicReadOwner} from '../api/_read-context.mjs';
import {createDashboardWorker} from '../cloudflare/web/worker.mjs';
let checks=0;const eq=(a,b,note)=>{assert.deepEqual(a,b,note);checks++;};
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const bounded=async work=>{let timer;try{return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Another invocation inherited unfinished I/O')),250);})]);}finally{clearTimeout(timer);}};
const cache=createLiveCache(),first=deferred(),entered=deferred();
const old=withPublicReadContext({},()=>cache('owner',()=>{entered.resolve();return first.promise;}));
await entered.promise;
let owner;
const fresh=await bounded(withPublicReadContext({},async()=>{
 owner=publicReadOwner();
 eq(await withReadAllowance(2,async()=>publicReadOwner()),owner,'History phases keep the same opaque invocation owner');
 return cache('owner',async()=>({at:'new'}));
}));
eq(fresh,{at:'new'},'A new invocation does not await a stranded first invocation');
first.resolve({at:'old'});await old;
eq(await withPublicReadContext({},()=>cache('owner',()=>{throw Error('Completed cache was lost');})),{at:'new'},'Late old work cannot overwrite the newer completed cache');
eq(typeof owner,'symbol','The cache identity cannot retain request objects or I/O');
const same=deferred();let loads=0;
await withPublicReadContext({},async()=>{
 const a=cache('same',()=>{loads++;return same.promise;}),b=cache('same',()=>{loads++;return same.promise;});
 await Promise.resolve();same.resolve('same');eq(await a,await b,'One invocation may reuse its own pending reading');
});
eq(loads,1,'Repeated reads inside one invocation still coalesce');
const node=createLiveCache();let nodeLoads=0;
await Promise.all([node('node',async()=>{nodeLoads++;return 1;}),node('node',async()=>{nodeLoads++;return 1;})]);
eq(nodeLoads,1,'Ordinary Node/archive callers retain their original coalescing');
const workerGate=deferred(),workerEntered=deferred();let calls=0;
const worker=createDashboardWorker({handlers:new Map([['/api/lpbook',async(_req,res)=>{
 const current=++calls;if(current===1){workerEntered.resolve();await workerGate.promise;}
 res.setHeader('cache-control','no-store');res.json({call:current});
}]]),cache:{match:async()=>undefined}});
const request=()=>new Request('https://cache.fixture.test/api/lpbook');
const env={ASSETS:{fetch:async()=>new Response('fixture')}};
const stuck=worker.fetch(request(),env);await workerEntered.promise;
eq(await (await bounded(worker.fetch(request(),env))).json(),{call:2},'The outer Worker does not share unfinished Response objects either');
workerGate.resolve();await stuck;
console.log('Worker cache ownership, interrupted refresh recovery and completed evidence: '+checks+' assertions passed.');
