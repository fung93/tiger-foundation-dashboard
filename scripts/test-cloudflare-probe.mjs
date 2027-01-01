import {VAULT_CHANGE,ACTIVE_WALLETS,PRIOR_WALLETS,VAULT_WALLET,FORMER_VAULT} from '../vault-config.mjs';
import assert from 'node:assert/strict';
import {probe,probeWithRecovery,waitForShell,failureCategory,reportProbe,verificationWebsite,verifySignIn} from './verify-cloudflare.mjs';
let n=0;const eq=(a,b,note)=>{assert.deepEqual(a,b,note);n++;};
for(const [code,body,headers,expected] of [
  [401,{error:'Sign in'},{'cache-control':'private, no-store'},true],
  [200,{conversation:{turns:[]}}, {},false],
  [401,{error:'Sign in',conversation:{}},{'cache-control':'private, no-store'},false],
  [401,{error:'Sign in'},{'cache-control':'private, no-store','set-cookie':'unexpected'},false],
]){
  const result=await verifySignIn({fetcher:async(url,init)=>{
    assert.equal(url,init.headers.origin+'/api/agent-investor');
    assert.deepEqual(JSON.parse(init.body),{action:'conversation'});
    assert.equal(init.method,'POST');
    return Response.json(body,{status:code,headers});
  }});
  eq(result.ok,expected,'Only an uncached anonymous denial passes');
  assert(!JSON.stringify(result).includes('turns'));
}
{
  let calls=0;
  const result=await probeWithRecovery('/api/lpbook?view=base-portfolio',{pause:async()=>{},fetcher:async()=>{
    if(++calls===1)return Response.json({error:'timeout'},{status:502});
    return Response.json({schemaVersion:'base-portfolio-v1',complete:true});
  }});
  eq([calls,result.ok],[2,true],'Recover a transient Base timeout with a verified read');
}
const response=value=>async()=>Response.json(value);
eq(verificationWebsite(),'https://tiger-foundation-web.evalissol.workers.dev','Existing automatic checks keep their live website until cutover');
eq(verificationWebsite('https://tigerfoundation.evalissol.workers.dev'),'https://tigerfoundation.evalissol.workers.dev','The new dashboard has an explicit verification target');
for(const value of ['http://tigerfoundation.evalissol.workers.dev','https://tigerfoundation.evalissol.workers.dev/','https://user:private@tigerfoundation.evalissol.workers.dev','https://tigerfoundation.evalissol.workers.dev?key=private','https://untrusted.test','http://127.0.0.1']){
 assert.throws(()=>verificationWebsite(value),/configured dashboard/);n++;
}
let selectedAddress;
await probe('/api/morpho',{origin:verificationWebsite('https://tigerfoundation.evalissol.workers.dev'),fetcher:async url=>{
 selectedAddress=url.href;return Response.json({full:true,markets:[{},{},{},{}]});
}});
eq(selectedAddress,'https://tigerfoundation.evalissol.workers.dev/api/morpho','A selected new address reaches that website rather than silently checking the old one');
const checkpoint={wallets:ACTIVE_WALLETS,vaultChange:VAULT_CHANGE,positions:{'base:7070560':{status:'closed'}},runs:[{ts:Math.floor(Date.now()/1000),behind:{katana:0,robinhood:0,base:0}}]};
eq((await probe('/lpbook.json',{fetcher:response({...checkpoint,wallets:PRIOR_WALLETS,vaultChange:undefined})})).ok,false,'Old wallet exports cannot pass the release check');
for(const address of [VAULT_WALLET,FORMER_VAULT])eq((await probe('/api/vault',{fetcher:response({complete:true,address})})).ok,address===VAULT_WALLET,'Live Vault must match its current address');
const published=await probe('/lpbook.json',{fetcher:async()=>Response.json(checkpoint,{headers:{
 'x-lp-snapshot':'cloudflare','x-lp-automatic-at':String(checkpoint.runs[0].ts)
}})});
eq(published.automaticAt,checkpoint.runs[0].ts,'Report the Cron source time separately');
eq(published.snapshot,'cloudflare','Verify the deployed LP source');
eq((await probe('/lpbook.json',{fetcher:response(checkpoint)})).ok,true,'The deployed static LP checkpoint must be fresh and complete');
eq((await probe('/lpbook.json',{fetcher:response({runs:[{...checkpoint.runs[0],ts:checkpoint.runs[0].ts-7200}]})})).ok,false,'A successful collector cannot conceal an old deployed snapshot');
eq((await probe('/lpbook.json',{fetcher:response({runs:[{...checkpoint.runs[0],behind:{katana:0,robinhood:0,base:1}}]})})).ok,false,'An incomplete deployed checkpoint is not marked healthy');
eq((await probe('/lpbook.json',{fetcher:response(checkpoint)})).sourceAt,checkpoint.runs[0].ts,'Deployed checkpoint verification reports only its source time');
eq((await probe('/api/morpho',{fetcher:response({full:true,markets:[{},{},{},{}],ts:123})})).ok,true,'A complete financial reading passes');
eq((await probe('/api/morpho',{fetcher:response({full:false,markets:[],ts:123})})).reason,'incomplete_reading','HTTP 200 cannot conceal incomplete source coverage');
const body={full:false,markets:[],error:'Too many subrequests',secret:'never-log-fixture',generated:'never-log-fixture',balance:123456.78};
const result=await probe('/api/morpho',{fetcher:response(body)});
eq(result.reason,'subrequest_limit','The live probe identifies the native invocation request ceiling');
eq(JSON.stringify(result).includes('never-log-fixture'),false,'The diagnostic never returns response-body secrets');
eq(JSON.stringify(result).includes('123456.78'),false,'The diagnostic never logs financial values');
const partial=await probe('/api/lpbook',{fetcher:response({health:{errors:{base:'Too many subrequests'}}})});
eq(partial.sourceFailures,{base:'subrequest_limit'},'A partial HTTP 200 retains the classified per-source runtime failure');
eq((await probe('/api/morpho',{fetcher:async()=>new Response('<h1>Error 1102</h1>',{status:500})})).reason,'cpu_limit','Cloudflare HTML resource failures are recognized');
eq((await probe('/api/morpho',{fetcher:async()=>{throw Error('Request timed out');}})).reason,'timeout','Transport failures become bounded metadata');
eq(failureCategory('Cannot fetch from the same Worker; error 1042'),'worker_self_fetch','Recursive routing is distinguished from CPU failures');
let reads=0,pauses=0;
eq(await waitForShell('tiger-v206',{attempts:3,pause:async()=>{pauses++;},fetcher:async()=>new Response("var CACHE_VERSION = 'tiger-v"+(++reads===1?'205':'206')+"';")}),true,'A deploy finishing after the first poll is verified');
eq(reads,2,'Deployment polling stops as soon as the expected release is present');eq(pauses,1,'Only unfinished deployments pause');
eq(await waitForShell('tiger-v206',{attempts:2,pause:async()=>{},fetcher:async()=>new Response('old')}),false,'An old deployment cannot be called verified');
const notices=[];reportProbe({path:'/api/morpho',status:500,ok:false,reason:'cpu_limit'},{log:line=>notices.push(line),actions:true});
eq(notices.length,2,'Each production result has an accessible Actions annotation as well as a log');
eq(notices[1].includes('::error title=Cloudflare refresh::'),true,'Failed probes remain visible when log downloads are unavailable');
let shellFailure;await waitForShell('tiger-v206',{attempts:1,onAttempt:value=>{shellFailure=value;},fetcher:async()=>new Response('access denied',{status:403})});
eq(shellFailure.status,403,'A blocked production probe records its actual HTTP status');
const holdings={schemaVersion:'katana-holdings-v1',head:700000,head_ts:Math.floor(Date.now()/1000),kat_usd:1,
 network:{locked:1000,kat_supply:2000,avkat_supply:10,avkat_kat:12,avkat_rate:1.2,locks:10},
 holdings:{avkat:{amount:3,wallet_amount:1,collateral_amount:2}}};
for(const [reading,ok] of [[holdings,true],[{...holdings,head_ts:holdings.head_ts-151},false],[{...holdings,holdings:null},false]])
 eq((await probe('/api/vkat?view=holdings',{fetcher:response(reading)})).ok,ok,'Probe needs current and complete vKAT cards');
const revenue={schemaVersion:'katana-revenue-v1',status:'partial',generatedAt:new Date().toISOString(),
  sources:['swap','perps','vault_bridge','sequencer'].map((id,i)=>({id,periods:{30:{coveredDays:i<2?30:0}}}))};
const report=await probe('/api/vkat?view=revenue',{fetcher:response(revenue)});
eq(report.revenueComplete,false,'Reachable income readings distinguish incomplete retained revenue');
eq(report.revenueDaysOf30,{swap:30,perps:30,vault_bridge:0,sequencer:0},'The probe reports coverage without publishing amounts');
eq((await probe('/api/vkat?view=revenue',{fetcher:response({...revenue,status:'unavailable'})})).ok,false,'An unavailable history cannot pass by schema alone');
eq((await probe('/api/uni?view=history&chain=base',{fetcher:response({scope:['base'],coverage:{base:{current:true}},trades:[{chain:'base',verified:false,usd:null}]})})).ok,false,'A current cursor cannot hide an unpriced Base buy');
for(const [key,blocks] of [['base',26808],['bnb',65700]]){
 const path='/api/uni?view=history&chain='+key;
 const feed=(gap,error)=>({scope:[key],trades:[],coverage:{[key]:{current:gap===0,remainingBlocks:gap}},errors:error?{[key]:error}:{}});
 const steps=[feed(blocks,'UNI transfer reading limit reached'),feed(blocks-20000),feed(0)];
 const resumed=await probeWithRecovery(path,{pause:async()=>{},fetcher:async()=>Response.json(steps.shift())});
 eq(resumed.ok,true,'A verified history prefix can resume after exhausting the live interval');
 eq(steps.length,0,'The last retry has to prove the whole gap');
 const limited=feed(blocks,'UNI transfer source HTTP 429');
 let trials=0;
 const stalled=await probeWithRecovery(path,{pause:async ms=>eq(ms,10000,'Honor the transfer cooldown'),fetcher:async()=>{trials++;return Response.json(limited);}});
 eq(stalled.ok,false,'A repeated quota failure is visible');
 eq(stalled.remainingBlocks,{[key]:blocks},'Report the unread interval without wallet data');
 eq(trials,3,'A stuck checkpoint cannot retry indefinitely');
 for(const bad of [feed(blocks,'UNI transfer checkpoint changed'),feed(blocks,'UNI transfer source HTTP 403'),
   {...feed(0),trades:[{chain:key,verified:false,usd:null}]},{...feed(blocks),coverage:{[key]:{current:true,remainingBlocks:blocks}}}]){
  trials=0;
  const denied=await probeWithRecovery(path,{pause:async()=>{},fetcher:async()=>{trials++;return Response.json(bad);}});
  eq(denied.ok,false,'Neither an unverifiable proof nor a contradictory coverage claim can pass');
  if(bad.errors[key]||!bad.coverage[key].remainingBlocks)eq(trials,1,'No blind retries for invalid proofs');
 }
}
const feeView={health:{complete:true},at:Date.now()/1000,expected_pair_count:2,fee_pools:['A/B','A/B','C/D'].map(pairKey=>({pairKey,status:'fresh',recent:Object.fromEntries([7,14,21,30].map(d=>[d,{complete:true}]))}))};
eq((await probe('/api/strategy',{fetcher:response({...feeView,fee_pools:feeView.fee_pools.map(p=>({...p,recent:null}))})})).ok,false,'Missing ranges prevent a successful Strategy probe');
eq((await probe('/api/strategy',{fetcher:response(feeView)})).ok,true,'Multiple fee tiers do not disguise complete token-pair coverage');
eq((await probe('/api/strategy',{fetcher:response({expected_pair_count:1,fee_pools:[{pairKey:'A/B',status:'partial'}]})})).ok,false,'Present pool cards cannot conceal unavailable fee/volume readings');
eq((await probe('/api/strategy',{fetcher:response({expected_pair_count:2,fee_pools:[{pairKey:'A/B'},{pairKey:'A/B'}]})})).ok,false,'Duplicate tiers cannot conceal a missing token pair');
let recoveryReads=0;
const resumed=await probeWithRecovery('/api/lpbook',{pause:async()=>{},fetcher:async()=>Response.json({health:{errors:{},unread:[],unpriced:[],behind:{base:++recoveryReads<3?1000:0}}})});
eq(resumed.ok,true,'A bounded verified catch-up can finish across several live reads');eq(recoveryReads,3,'Catch-up stops immediately at the verified head');
const strategyBacklog=await probe('/api/uni?view=strategy',{fetcher:response({schemaVersion:'uni-strategy-view-v1',complete:false,book:{chains:{base:{head:300,cursor:200}}},errors:{}})});
eq(strategyBacklog.reason,'history_backlog','A proved cash-history prefix can recover through bounded subsequent probes');
eq(strategyBacklog.remainingBlocks,{base:100},'Cash catch-up retains its exact unread block count');
let accessReads=0;await probeWithRecovery('/api/lpbook',{pause:async()=>{},fetcher:async()=>{accessReads++;return Response.json({error:'RPC HTTP 403'});}});
eq(accessReads,1,'A denied provider is reported rather than hidden behind repeated probes');
console.log('Cloudflare live-probe coverage, deployment gates and private metadata: '+n+' assertions passed.');
