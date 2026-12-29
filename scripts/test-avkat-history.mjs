/* Fail the weekly endpoint after a previously verified reading. New blocks
   must still be checked on a capped peer, with no duplicate daily amounts. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {liveCompounds,packCompounds,refreshCompounds,unpackCompounds} from '../api/_avkat-history.mjs';
import {COMPOUND,VAULT,STRATEGY,TRANSFER,LOCK,DEPOSIT,summarizeCompounds} from '../api/_avkat-compounds.mjs';
import {withPublicReadContext,publicReadStats} from '../api/_read-context.mjs';
import {KAT,ESCROW,validCompounds} from '../vkat-core.mjs';

const anchor=Date.parse('2026-12-27T15:59:50Z')/1000,block=50000000;
const hex=n=>'0x'+n.toString(16),word=n=>n.toString(16).padStart(64,'0'),hash=n=>'0x'+word(n);
const prior={head:anchor,block,hash:hash(block),prices:[1,2,3,4,5,6,7],
  rates:['108','107','106','105','104','103','102','101'],
  rows:[{h:block-3,hash:hash(13),raw:10n**18n},{h:block-6*86400,hash:hash(12),raw:11n**18n}]};
const packed=packCompounds(prior);
const input=unpackCompounds(packed,anchor);
assert.deepEqual(packCompounds(input),packed);
const legacy=JSON.parse(JSON.stringify(packCompounds({...prior,rates:undefined})));
assert.equal(unpackCompounds(legacy,anchor).rates,undefined,'Old event snapshots still work');
assert.throws(()=>unpackCompounds(packCompounds({...prior,rates:['0']}),anchor),/snapshot/);
const bad=structuredClone(packed);bad.data.events.pop();
assert.throws(()=>unpackCompounds(bad,anchor),/snapshot/);
const snapshot=JSON.parse(readFileSync(new URL('../avkat-events.json',import.meta.url),'utf8'));
assert(unpackCompounds(snapshot,snapshot.data.head).rows.length);
let behind,unavailable,reorg,malformed,groups;
function setup(n){
  behind=n;unavailable=false;reorg=false;malformed=false;groups=[];
}
const daySource=async()=>({prices:[10,9,8,7,6,5,4],rates:['110','109',...prior.rates.slice(1,7)]});
const fetcher=async(url,init)=>{
  const host=new URL(url).hostname;
  if(unavailable||host==='rpc.katanarpc.com')return new Response(null,{status:503});
  if(host==='mcp.katana.network')return new Response(null,{status:429});
  const head=block+behind,queries=JSON.parse(init.body);
  function reply(q){
    const result=value=>({id:q.id,result:value});
    if(q.method==='eth_chainId')return result(hex(747474));
    if(q.method==='eth_blockNumber')return result(hex(head+30));
    if(q.method==='eth_getBlockByNumber'){
      const n=Number(q.params[0]);return result({number:hex(n),hash:hash(n+(reorg&&n===block?1:0)),timestamp:hex(anchor+n-block)});
    }
    if(q.method==='eth_call'&&q.params[0].to===VAULT)return result(hash(Number(q.params[1])===block+9?109:110));
    if(q.method==='eth_call')return result('0x'+word(1000000n<<96n)+'0'.repeat(384));
    const f=q.params[0],a=Number(f.fromBlock),b=Number(f.toBlock);
    assert.equal(q.method,'eth_getLogs');assert(a>block&&b<=head);
    assert(b-a+1<=(host==='katana.drpc.org'?100:1000));
    if(f.topics[0]===COMPOUND)groups.push([a,b]);
    const h=block+12;
    if(h<a||h>b||f.topics[0]===DEPOSIT||malformed&&f.topics[0]===TRANSFER)return result([]);
    const val=word(3n*10n**18n);
    const addresses={[COMPOUND]:VAULT,[TRANSFER]:KAT,[LOCK]:STRATEGY};
    const topic=f.topics[0];assert.equal(f.address,addresses[topic]);
    if(topic===TRANSFER)assert.equal(f.topics[2],'0x'+word(ESCROW.slice(2)));
    return result([{address:f.address,topics:f.topics,blockNumber:hex(h),transactionHash:hash(14),
      blockHash:hash(h),logIndex:'0x1',data:'0x'+(topic===LOCK?word(1):'')+val}]);
  }
  return Response.json(Array.isArray(queries)?queries.map(reply).reverse():reply(queries));
};
async function run(options={}){
 return withPublicReadContext({},async()=>{
   const value=await refreshCompounds(input,{fetcher,now:anchor+behind+30,daySource,...options});
   assert(publicReadStats().used<=44);
   return value;
 });
}
setup(1087);
const updated=await run();
assert.deepEqual(groups,[[block+1,block+1000],[block+1001,block+1087]]);
assert.equal(updated.block,block+1087);
assert.equal(updated.rows.length,2,'Expire the oldest MYT day and append one new reward');
const summary=await summarizeCompounds(updated,{priceSource:()=>updated.prices,includeMcp:false});
assert.deepEqual(summary.rates,updated.rates);
assert.equal(summary.days[0].kat,3);assert.equal(summary.days[1].kat,1);
assert.equal(summary.days[0].usd,30);assert.equal(summary.days[1].usd,9);
setup(250);
const viaThird=await run({fetcher:async(url,opts)=>url.includes('thirdweb')?new Response(null,{status:429}):fetcher(url,opts)});
assert.deepEqual(groups,[[block+1,block+100],[block+101,block+200],[block+201,block+250]]);
assert.equal(viaThird.rows.length,2);
const onlySmall=await run({daySource:undefined,fetcher:async(url,opts)=>url.includes('drpc')?fetcher(url,opts):new Response(null,{status:503})});
assert.deepEqual(onlySmall.rates,['110','109','107','106','105','104','103','102'],'Read the real midnight close and carry forward only final rates');
assert.deepEqual(onlySmall.prices,[1,1,2,3,4,5,6],'Small peer verifies fresh quotes and retains only final closes');
setup(150);
const missingQuotes=await run({daySource:async()=>{throw Error('no prices');}});
assert.deepEqual(missingQuotes.rates,[null,null,'107','106','105','104','103','102'],'Never copy an intraday rate into a closing observation');
assert.deepEqual(missingQuotes.prices,[null,null,2,3,4,5,6],'Yesterday must not inherit an intraday quote');
setup(150);malformed=true;
assert.equal((await run()).saved,true,'Do not advance without the escrow leg');
setup(150);reorg=true;
await assert.rejects(run(),/unavailable/);
setup(7160);
const advance=await run();
assert.equal(advance.partial,true,'Larger outages save an older verified interval');
assert.equal(advance.block,block+7000);
const resumed=await refreshCompounds(unpackCompounds(packCompounds(advance),anchor+behind+30),
  {fetcher,now:anchor+behind+30,daySource});
assert(!resumed.partial&&!resumed.saved);
assert.equal(resumed.block,block+7160);
assert.deepEqual(groups.at(-1),[block+7001,block+7160]);
assert.equal(resumed.rows.length,2);
setup(150);unavailable=true;
assert.equal((await run()).head,anchor,'A failed attempt never changes the timestamp');
setup(86401);unavailable=true;
await assert.rejects(run(),/unavailable/);
const originalFetch=globalThis.fetch;
try{
  setup(250);
  const edge=new Map(),storage={match:async k=>edge.get(k.url)?.clone(),put:async(k,r)=>edge.set(k.url,r)};
  const now=Date.now;
  try{
    Date.now=()=>1000*(anchor+behind+30);
    globalThis.fetch=fetcher;
    const v=await withPublicReadContext({},()=>liveCompounds({origin:'https://test.invalid',edge:storage,
      snapshotFetch:async()=>Response.json(packed)}),{limit:44});
    assert(validCompounds(v)&&!v.saved&&v.rates.every(Boolean));
    assert.equal(v.days[0].kat,3);assert.equal(edge.size,1);
    behind+=320;unavailable=true;
    const fallback=await liveCompounds({origin:'https://test.invalid',edge:storage});
    assert.equal(fallback.saved,true);assert.equal(fallback.at,v.at);
    unavailable=false;
    const recovered=await liveCompounds({origin:'https://test.invalid',edge:storage});
    assert(!recovered.saved);assert(recovered.at>v.at);
  }finally{Date.now=now;}
}finally{globalThis.fetch=originalFetch;}
console.log('avKAT rolling snapshots, rollover, restricted peers, pricing, reorgs, outage and recovery passed.');
