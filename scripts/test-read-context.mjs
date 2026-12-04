import assert from 'node:assert/strict';
import {withPublicReadContext,withReadAllowance,publicReadStats,publicReadFetch,requestResource,peerHealth,rpcSources,safeRpcMessage,PUBLIC_READ_LIMIT} from '../api/_read-context.mjs';
import {createUniRpc} from '../api/_uni-reader.mjs';
import {createUniTransferBatch} from '../api/_uni-transfers.mjs';
import {UNI_CHAINS} from '../api/_uni-config.mjs';
import {CFG,pad,rpc,currentBlock,multi} from '../api/_core.mjs';
import {TRANSFER} from '../uni-trade-core.mjs';
let n=0;const eq=(a,b,m)=>{assert.deepEqual(a,b,m);n++;};
const previous=globalThis.fetch,requests=[];
try{
 globalThis.fetch=async(url,init)=>{requests.push({url,init});await Promise.resolve();return Response.json({result:'0x1'});};
 eq(publicReadStats(),null,'Ordinary Node/archive readers do not inherit a Worker limit');
 await withPublicReadContext({},async()=>{
  const results=await Promise.allSettled(Array.from({length:6},()=>publicReadFetch('https://public.fixture.test')));
  eq(results.filter(r=>r.status==='fulfilled').length,2,'Concurrent retries share one atomic HTTP request budget');
  eq(requests.length,2,'The excess requests never reach the network');
  eq(results.filter(r=>r.status==='rejected').every(r=>r.reason.budgetExhausted&&r.reason.retryable===false),true,'Budget errors stop retry loops');
  eq(publicReadStats(),{used:2,limit:2},'Reported counts reflect upstream HTTP requests');
 },{limit:2});
 eq(requests.every(r=>r.init.redirect==='manual'),true,'Runtime RPC redirects cannot leak configured credentials or evade counting');
 await withPublicReadContext({},async()=>{
  const parent=requestResource('queue',()=>({scope:'current'}),()=>null);
  await withReadAllowance(2,async()=>{
   eq(requestResource('queue',()=>({scope:'history'}),()=>null)===parent,false,'Historical work cannot leave a queue or pending promise in the valuation context');
   await publicReadFetch('https://public.fixture.test');await publicReadFetch('https://public.fixture.test');
   await assert.rejects(()=>publicReadFetch('https://public.fixture.test'),e=>e.budgetExhausted);n++;
  });
  await publicReadFetch('https://public.fixture.test');
  eq(publicReadStats(),{used:3,limit:4},'A failed historical scan preserves the current reading allowance within the same total limit');
  eq(requestResource('queue',()=>null,()=>null),parent,'Valuation keeps its own request-owned transport');
 },{limit:4});
 const resources=[];
 const contexts=await Promise.all(['first','second'].map(label=>withPublicReadContext({BASE_RPC_URL:'https://private.fixture.test/'+label+'-private-key'},async()=>{
  const resource=requestResource('queue',()=>({label}),()=>{throw Error('Wrong fallback');});resources.push(resource);
  await Promise.resolve();
  eq(requestResource('queue',()=>null,()=>null),resource,'A request retains its own RPC queue');
  await publicReadFetch(rpcSources('base',['https://public.fixture.test'])[0]);
  eq(publicReadStats().used,1,'Concurrent invocations have independent limits');
  return rpcSources('base',[])[0];
 })));
 eq(resources[0]===resources[1],false,'Active RPC queues are never shared between invocations');
 eq(contexts,['https://private.fixture.test/first-private-key','https://private.fixture.test/second-private-key'],'Concurrent private provider bindings cannot cross requests');
 const fact=await withPublicReadContext({},async()=>{const f=peerHealth('fixture');f.verified.add('verified');return f;});
 eq(await withPublicReadContext({},async()=>peerHealth('fixture').verified.has('verified')),true,'Completed chain identity facts may be reused');
 eq(Object.values(fact).some(v=>v instanceof Promise),false,'Shared provider health contains no request-bound network promises');
 const secret='fixture-rpc-key-12345';
 await withPublicReadContext({BASE_RPC_URL:'https://rpc.fixture.test/v1/'+secret+'?apikey='+secret},async()=>{
  const message=safeRpcMessage('Denied https://rpc.fixture.test/v1/'+secret+'?apikey='+secret+' key '+secret);
  eq(message.includes(secret)||message.includes('https://'),false,'Upstream errors cannot expose RPC URLs or their secret path/query values');
 });
 await assert.rejects(()=>withPublicReadContext({BASE_RPC_URL:'http://rpc.fixture.test'},async()=>rpcSources('base',[])),/HTTPS/);n++;
 eq(PUBLIC_READ_LIMIT<50,true,'The HTTP budget leaves room for the platform cache and asset operations');

 const blockAt=Math.floor(Date.now()/1000);let invalidHeaders=0;
 globalThis.fetch=async(url,init)=>{
  const q=JSON.parse(init.body);
  if(q.method==='eth_chainId')return Response.json({result:'0x2105'});
  eq(q.method,'eth_getBlockByNumber','The Base valuation obtains its number and timestamp from the same header');
  eq(q.params,['latest',false],'A fresh tip does not depend on another provider having the previous peer’s newest block');
  if(url===UNI_CHAINS.base.rpcs[0]){invalidHeaders++;return Response.json({result:null});}
  return Response.json({result:{number:'0x123',timestamp:'0x'+blockAt.toString(16)}});
 };
 await withPublicReadContext({},async()=>{
  eq((await currentBlock(CFG.baseRpc)).number,'0x123','A missing primary header recovers through another chain-verified provider');
 });
 eq(invalidHeaders,1,'An invalid primary header is not accepted or retried as a valid valuation');
 const W=v=>pad(BigInt(v).toString(16)),complete='0x'+[32,1,32,1,64,32,7].map(W).join('');let malformed=0;
 globalThis.fetch=async(url,init)=>{
  const q=JSON.parse(init.body);
  if(q.method==='eth_chainId')return Response.json({result:'0x'+(4663).toString(16)});
  if(url===CFG.rhRpcs[0]){malformed++;return Response.json({result:'0x'});}
  eq(q.params[1],'0x64','Multicall failover keeps the original valuation block');
  return Response.json({result:complete});
 };
 await withPublicReadContext({},async()=>{
  eq(await multi(CFG.rhRpc,[{to:CFG.rhNpm,data:'0x70a08231'+pad(CFG.wallet)}],'0x64'),[{ok:true,data:'0x'+W(7)}],
   'Malformed contract data fails over before it can turn into a missing wallet or LP');
 });
 eq(malformed,1,'An incomplete multicall source is rejected once');

 globalThis.fetch=async(_url,init)=>{
  requests.push({});const q=JSON.parse(init.body);
  return q.method==='eth_getLogs'?new Response('',{status:503}):Response.json({result:q.method==='eth_chainId'?'0x2105':'0x64'});
 };
 await withPublicReadContext({},async()=>{
  await withReadAllowance(3,async()=>{
   await assert.rejects(()=>rpc(CFG.baseRpc,'eth_getLogs',[{fromBlock:'0x1',toBlock:'0x2'}]),e=>e.budgetExhausted);n++;
  });
  eq(await rpc(CFG.baseRpc,'eth_blockNumber',[]),'0x64','The actual LP transport can value the current wallet after its historical phase exhausts the allowance');
  eq(publicReadStats().used<=8,true,'Historical and valuation phases still share the single invocation ceiling');
 },{limit:8});

 // These are the real fallback loops which previously exhausted Cloudflare's
 // ceiling. Exhaustion must stop them before trying each remaining provider.
 globalThis.fetch=async()=>{requests.push({});return new Response('',{status:503});};
 let before=requests.length;
 await withPublicReadContext({},async()=>{
  const rpc=createUniRpc(UNI_CHAINS.base,{timeoutMs:2000});
  await assert.rejects(()=>rpc('eth_blockNumber',[]),e=>e.budgetExhausted===true);n++;
 },{limit:2});
 eq(requests.length-before,2,'UNI RPC failover respects the aggregate invocation limit');
 before=requests.length;
 await withPublicReadContext({},async()=>{
  const read=createUniTransferBatch(UNI_CHAINS.base,{timeoutMs:2000});
  await assert.rejects(()=>read([{address:UNI_CHAINS.base.uni.address,topics:[TRANSFER,CFG.wallets.map(w=>'0x'+pad(w.address)),null],fromBlock:'0x1',toBlock:'0x2'}]),e=>e.budgetExhausted===true);n++;
 },{limit:2});
 eq(requests.length-before,2,'Transfer/batch fallback shares the same HTTP ceiling');
 const beforeNode=requests.length;
 await Promise.all(Array.from({length:45},()=>publicReadFetch('https://public.fixture.test')));
 eq(requests.length-beforeNode,45,'Archive jobs keep their existing independent budgets');
}finally{globalThis.fetch=previous;}
console.log('Worker request isolation, aggregate RPC limits, credential redaction and archive compatibility: '+n+' assertions passed.');
