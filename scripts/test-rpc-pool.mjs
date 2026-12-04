/* Provider failover must preserve chain identity, pinning and complete intervals. */
import assert from 'node:assert/strict';
import '../rpc-reader.js';
const A='https://a.rpc.test',B='https://b.rpc.test',C='https://c.rpc.test',id='0x'+(4663).toString(16);
let n=0;const eq=(a,b,note)=>{assert.deepEqual(a,b,note);n++;};
const response=result=>Response.json({jsonrpc:'2.0',id:1,result});
function fixture(send,options={}){
 let clock=Date.now();const calls=[];
 const read=globalThis.TigerRpc.createPool({urls:[A,B,C],chainId:4663,paceMs:0,timeoutMs:100,totalTimeoutMs:1000,
  ...options,now:()=>clock,sleep:async ms=>{clock+=ms;},fetch:async(url,init)=>{const q=JSON.parse(init.body);calls.push({url,...q});return send(url,q);}});
 return {read,calls,advance:ms=>{clock+=ms;}};
}
{
 const f=fixture((url,q)=>q.method==='eth_chainId'?response(id):url===A?new Response('',{status:429,headers:{'retry-after':'20'}}):response('0x64'));
 eq(await f.read('eth_blockNumber',[]),'0x64','A rate-limited primary falls back without repeating the blocked request');
 eq(f.calls.filter(c=>c.url===A&&c.method==='eth_blockNumber').length,1,'Only one attempt reaches the rate-limited source');
 const before=f.calls.length;await f.read('eth_call',[{to:'0x1',data:'0x2'},'0x64']);
 eq(f.calls.slice(before).map(c=>c.url),[B],'The next read starts with the provider that succeeded');
 eq(f.calls.at(-1).params,[{to:'0x1',data:'0x2'},'0x64'],'Pinned blocks and calldata are passed through unchanged');
 const count=f.calls.length;await assert.rejects(()=>f.read('eth_sendRawTransaction',['0x1']),/Read-only/);n++;
 eq(f.calls.length,count,'A signing or submission method never reaches a provider');
}
{
 const f=fixture((url,q)=>q.method==='eth_chainId'?response(url===A?'0x1':id):response('0x65'));
 eq(await f.read('eth_blockNumber',[]),'0x65','A peer on the wrong network cannot supply a balance');
 eq(f.calls.filter(c=>c.url===A).map(c=>c.method),['eth_chainId'],'Only identity is queried on a wrong-chain peer');
 await f.read('eth_blockNumber',[]);
 eq(f.calls.filter(c=>c.url===A).length,1,'A rejected chain stays excluded for the lifetime of the pool');
}
{
 let broken=true;const f=fixture((_url,q)=>q.method==='eth_chainId'?response(id):broken?new Response('',{status:429}):response('0x66'));
 await assert.rejects(()=>f.read('eth_blockNumber',[]),/429/);n++;
 const count=f.calls.length;await assert.rejects(()=>f.read('eth_blockNumber',[]),/429/);n++;
 eq(f.calls.length,count,'Cooling-down peers are not hammered by the next poll');
 broken=false;f.advance(10001);eq(await f.read('eth_blockNumber',[]),'0x66','Provider recovery produces a new live read after the rate-limit cooldown');
}
{
 const f=fixture((url,q)=>{
  if(q.method==='eth_chainId')return response(id);
  if(url===A)return new Response('',{status:429});
  const filter=q.params[0],from=Number(filter.fromBlock),to=Number(filter.toBlock);
  if(url===C)return response([{source:'complete-C',from,to}]);
  if(to-from>1)return response(Array(10000).fill({}));
  if(from===1)return response([{source:'partial-B'}]);
  return new Response('',{status:503});
 });
 eq(await f.read('eth_getLogs',[{fromBlock:'0x1',toBlock:'0x4'}]),[{source:'complete-C',from:1,to:4}],
  'Failover retries the whole original interval and never combines an incomplete provider prefix');
}
{
 const f=fixture((_url,q)=>q.method==='eth_chainId'?response(id):q.method==='eth_getLogs'?new Response('',{status:403}):response('0x67'));
 await assert.rejects(()=>f.read('eth_getLogs',[{fromBlock:'0x1',toBlock:'0x2'}]),/403/);n++;
 eq(await f.read('eth_blockNumber',[]),'0x67','A provider denying historical logs can still supply current wallet readings');
 const before=f.calls.length;await assert.rejects(()=>f.read('eth_getLogs',[{fromBlock:'0x1',toBlock:'0x2'}]),/403/);n++;
 eq(f.calls.length,before,'Historical-method access failures cool down without blocking current reads');
}
{
 const f=fixture((url,q)=>{
  if(q.method==='eth_chainId')return response(id);
  if(url!==A)return new Response('',{status:403});
  const filter=q.params[0],from=Number(filter.fromBlock),to=Number(filter.toBlock);
  return response(to-from>1?Array(10000).fill({}):[{from,to}]);
 },{logMaxRequests:2});
 await assert.rejects(()=>f.read('eth_getLogs',[{fromBlock:'0x1',toBlock:'0x4'}]),/query limit/);n++;
 eq(await f.read('eth_getLogs',[{fromBlock:'0x1',toBlock:'0x2'}]),[{from:1,to:2}],
  'An actionable range limit survives denied fallback peers so the next smaller interval can complete');
}
console.log('Read-only RPC pools, chain identity, pinned reads and rate-limit recovery: '+n+' assertions passed.');
