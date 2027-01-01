/* Read-only production probe. Logs status/source metadata, never response bodies,
   balances, credentials or owner conversations. No schedule or collector. */
import {migratedVault,VAULT_WALLET,FORMER_VAULT,VAULT_RECEIPTS} from '../vault-config.mjs';
import {replayUniStrategy} from '../uni-strategy-core.mjs';
import {freshVkatHoldings,validCompounds} from '../vkat-core.mjs';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

export const VERIFICATION_WEBSITES=Object.freeze([
 'https://tiger-foundation-web.evalissol.workers.dev',
 'https://tigerfoundation.evalissol.workers.dev',
]);
export function verificationWebsite(value=VERIFICATION_WEBSITES[0]){
 if(!VERIFICATION_WEBSITES.includes(value))throw Error('Choose a configured dashboard verification address.');
 return value;
}
export const WEBSITE=verificationWebsite(process.env.TIGER_WEBSITE_ORIGIN||undefined);
const pricedTrades=(v,chain)=>Array.isArray(v.trades)&&!v.errors?.[chain+'_cost']
  &&v.trades.filter(t=>t.chain===chain).every(t=>t.verified===true&&Number.isFinite(t.usd)&&Number.isFinite(t.price));
const liveUni='/api/uni?view=live',historyUni=chain=>'/api/uni?view=history&chain='+chain;
const poolPath=key=>'/api/uni?chain='+key;
const guideChain=path=>['base','bnb'].find(key=>poolPath(key)===path);
const currentQuote=(v,key)=>{
  const c=v.chains?.find(row=>row.key===key);
  return c?.quoteComplete===true&&Number.isSafeInteger(c.at)&&Math.abs(Date.now()/1000-c.at)<=180
    &&v.pools?.some(p=>p.chain===key&&!p.retained&&p.at===c.at&&p.block===c.block&&Number.isFinite(p.price)&&p.price>0);
};
const currentTrades=(v,key)=>v.scope?.length===1&&v.scope[0]===key&&v.coverage?.[key]?.current===true
  &&v.coverage[key].remainingBlocks===0&&!v.errors?.[key]&&pricedTrades(v,key);
const agentStatus='/api/agent-investor?action=status';
const readinessFlag = value => typeof value === 'boolean' ? value : null;
// Reject a healthy-looking response served from a previous wallet registry.
// Replay the actual two receipts without logging addresses or financial data.
function currentVaultStrategy(v){
  try{
    if(v.complete!==true||!migratedVault(v.book))return false;
    const state=replayUniStrategy(v.book);
    return state.wallets.some(w=>w.owner===VAULT_WALLET)
      && !state.wallets.some(w=>w.owner===FORMER_VAULT)
      && ![...state.funding,...state.settlements].some(f=>VAULT_RECEIPTS.some(r=>r.block===f.block&&r.hash===f.hash));
  }catch{return false;}
}
export const CHECKS=[
  [agentStatus,v=>v.configured===true&&v.authenticated===false&&v.readiness?.analyst===true],
  ['/lpbook.json',v=>migratedVault(v)&&v.positions?.['base:7070560']?.status==='closed'&&Number.isSafeInteger(v.runs?.at(-1)?.ts)&&Date.now()-v.runs.at(-1).ts*1000>=-60000
    &&Date.now()-v.runs.at(-1).ts*1000<=90*60000&&!Object.keys(v.runs.at(-1).errors||{}).length
    &&['katana','robinhood','base'].every(chain=>v.runs.at(-1).behind?.[chain]===0)],
  ['/api/morpho',v=>v.full===true&&Array.isArray(v.markets)&&v.markets.length===4],
  [liveUni,v=>Array.isArray(v.chains)&&v.chains.length===2&&['base','bnb'].every(key=>currentQuote(v,key))],
  ...['base','bnb'].map(key=>[poolPath(key),v=>currentQuote(v,key)&&v.pools.filter(p=>p.chain===key).every(p=>
    !p.retained&&!p.tradingRetained&&!p.feeHistoryRetained&&p.feeWindow?.verified&&p.feeWindow.toTs===p.at
    &&p.tradingWindow?.toTs===p.at&&p.tradingWindow.fromTs===p.feeWindow.fromTs
    &&p.at-p.tradingWindow.fromTs>=82800&&p.at-p.tradingWindow.fromTs<=90000
    &&[p.volume24hUsd,p.fees24hUsd,p.apr].every(n=>Number.isFinite(n)&&n>=0))]),
  ['/api/uni?view=market',v=>v.complete===true&&v.schemaVersion==='uni-market-view-v1'],
  [historyUni('base'),v=>currentTrades(v,'base')],
  [historyUni('bnb'),v=>currentTrades(v,'bnb')],
  ['/api/uni?view=strategy',currentVaultStrategy],
  ['/api/lpbook?scope=uni',v=>v.uni?.complete===true],
  ['/api/lpbook?view=base-portfolio',v=>v.complete===true&&v.schemaVersion==='base-portfolio-v1'],
  ['/api/lpbook',v=>!!v.health&&!Object.keys(v.health.errors||{}).length
    &&!(v.health.unread||[]).length&&!(v.health.unpriced||[]).length
    &&Object.values(v.health.behind||{}).every(n=>n===0)],
  ['/api/vault',v=>v.complete===true&&v.address===VAULT_WALLET],
  ['/api/lp',v=>Array.isArray(v.positions)&&!(v.errors||[]).length],
  ['/api/fables',v=>Array.isArray(v.lps)&&Array.isArray(v.locks)],
  ['/api/strategy',v=>v.health?.complete===true&&Number.isFinite(v.at)&&Date.now()/1000-v.at<=150&&v.at<=Date.now()/1000+30
    &&Array.isArray(v.fee_pools)&&v.fee_pools.length>0&&new Set(v.fee_pools.map(p=>p.pairKey)).size===v.expected_pair_count
    &&v.fee_pools.every(p=>p.status==='fresh'&&[7,14,21,30].every(d=>p.recent?.[d]?.complete===true))],
  ['/api/vkat?view=holdings',freshVkatHoldings],
  ['/api/vkat?view=compounding',v=>validCompounds(v)&&!v.saved&&v.rates?.every(Boolean)&&v.days.every(d=>Number.isFinite(d.usd))],
  ['/api/vkat?view=revenue',v=>v.schemaVersion==='katana-revenue-v1'&&['complete','partial'].includes(v.status)
    &&Array.isArray(v.sources)&&v.sources.length===4&&['swap','perps','vault_bridge','sequencer'].every(id=>
      v.sources.some(s=>s.id===id&&Number.isInteger(s.periods?.[30]?.coveredDays)))
    &&Date.now()-Date.parse(v.generatedAt)<=900000&&Date.parse(v.generatedAt)<=Date.now()+30000],
  ['/api/kat-trades',v=>Array.isArray(v.trades)],
];

export function failureCategory(text=''){
  if(/1102|exceeded.*cpu|cpu.*limit|exceeded resource/i.test(text))return 'cpu_limit';
  if(/1042|same worker|recursive.*fetch/i.test(text))return 'worker_self_fetch';
  if(/too many subrequests|subrequest.*limit/i.test(text))return 'subrequest_limit';
  if(/1101|script threw exception/i.test(text))return 'runtime_exception';
  if(/timed?\s*out|timeout|abort|deadline/i.test(text))return 'timeout';
  if(/reading limit|query limit|budget/i.test(text))return 'reading_budget';
  if(/different request|I\/O.*another|ioContext/i.test(text))return 'request_context';
  if(/trade cost|trade verification|receipt verification/i.test(text))return 'pending_trade_cost';
  if(/HTTP 400/i.test(text))return 'provider_rejected_request';
  if(/pruned/i.test(text))return 'archive_unavailable';
  if(/403|forbidden/i.test(text))return 'provider_access';
  if(/429|rate.limit/i.test(text))return 'rate_limited';
  if(/method.*(?:not supported|disabled|not available|not found|does not exist)|unsupported method/i.test(text))return 'method_unavailable';
  if(/block range|log.*limit|more than.*(?:logs|results)|limit.*(?:blocks|logs|results)|query.*(?:exceed|limit)/i.test(text))return 'log_range_limit';
  if(/chain.*(?:mismatch|does not match|wrong)|wrong chain/i.test(text))return 'chain_mismatch';
  if(/invalid (?:params|parameters|argument)/i.test(text))return 'invalid_rpc_request';
  if(/saved.*HTTP|snapshot|malformed/i.test(text))return 'snapshot_unavailable';
  return 'source_unavailable';
}

export async function probe(path,{origin=WEBSITE,fetcher=fetch,timeoutMs=guideChain(path)?50000:25000}={}){
  const url=new URL(path,origin),guide=guideChain(path);
  try{
    const response=await fetcher(url,{signal:AbortSignal.timeout(timeoutMs),cache:'no-store',redirect:'manual'});
    const text=await response.text();let value;try{value=JSON.parse(text);}catch{}
    const spec=CHECKS.find(([p])=>p===path),ok=response.ok&&!!value&&!value.error&&!!spec?.[1](value);
    const at=path==='/lpbook.json'?value?.runs?.at(-1)?.ts:value?.generated||value?.generated_at||value?.generatedAt||value?.at||value?.ts||value?.checkedAt;
    const sourceAt=typeof at==='number'&&Number.isFinite(at)&&at>=1e9&&at<1e13?at:
      typeof at==='string'&&/^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(at)&&Number.isFinite(Date.parse(at))?at:null;
    const failures=value?.health?.errors||value?.errors;
    const sourceFailures=Array.isArray(failures)?Object.fromEntries(failures.map((error,i)=>['reading_'+i,failureCategory(String(error))])):
      failures&&typeof failures==='object'?Object.fromEntries(Object.entries(failures)
        .filter(([key])=>/^[a-z0-9 ():_-]{1,60}$/i.test(key)).map(([key,error])=>[key,failureCategory(String(error))])):{};
    if((path===liveUni||guide)&&!ok&&Array.isArray(value?.chains)){
      for(const key of guide?[guide]:['base','bnb'])if(guide||!currentQuote(value,key)){
        const chain=value.chains.find(c=>c.key===key),reason=guide?chain?.historyReason||chain?.reason:chain?.reason;
        sourceFailures[key]=/^(?:budget_exhausted|timeout|rate_limited|contract_read_failed|stale_chain|chain_mismatch|log_range_limit|method_unavailable|source_http_\d{3})$/.test(reason)?reason:'source_unavailable';
      }
    }
    const progress=guide?{[guide]:value?.chains?.find(c=>c.key===guide)?.remainingPoolBlocks}:value?.health?.behind||(value?.schemaVersion==='uni-strategy-view-v1'
      ?Object.fromEntries(Object.entries(value.book?.chains||{}).map(([key,state])=>[key,state.head-state.cursor]))
      :Object.fromEntries(Object.entries(value?.coverage||{}).filter(([key])=>!value.scope||value.scope.includes(key)).map(([key,c])=>[key,c?.remainingBlocks])));
    const remainingBlocks=Object.fromEntries(Object.entries(progress||{}).filter(([key,count])=>
      /^[a-z]{1,15}$/.test(key)&&Number.isSafeInteger(count)&&count>0));
    const backlog=Object.keys(remainingBlocks).length>0&&!Object.keys(sourceFailures).length;
    const requests=Number(response.headers.get('x-dashboard-upstream-requests'));
    const snapshot = response.headers.get('x-lp-snapshot');
    const automaticAt=Number(response.headers.get('x-lp-automatic-at'));
    return {path,status:response.status,ok,...(path==='/lpbook.json' && ['repository','cloudflare'].includes(snapshot)?{snapshot}:{}),...(response.headers.has('x-dashboard-upstream-requests')&&Number.isInteger(requests)&&requests>=0&&requests<=46?{upstreamRequests:requests}:{}),...(!ok?{reason:response.ok&&!value?.error?(backlog?'history_backlog':'incomplete_reading'):failureCategory(value?.error||text)}:{}),
      ...(sourceAt!==null?{sourceAt}:{}),
      ...(path==='/lpbook.json'&&Number.isSafeInteger(automaticAt)&&automaticAt>=1e9&&automaticAt*1000<=Date.now()+60000?{automaticAt}:{}),
      ...(path===agentStatus?{analystAvailable:readinessFlag(value?.readiness?.analyst),
        agentConfigured:readinessFlag(value?.configured),monitorConfigured:readinessFlag(value?.readiness?.monitor),
        ownerConfigured:readinessFlag(value?.readiness?.owner),storageConfigured:readinessFlag(value?.readiness?.storage),
        reviewInputs:readinessFlag(value?.readiness?.reviewInputs),
        lpCheck:Object.fromEntries(['Complete','Original','Verified','Priced','Natural','Correct','Relevant','Reviewed','Restored','AllReplies','SomeReplies'].map(field=>
          [field.toLowerCase(),readinessFlag(value?.readiness?.['lpCheck'+field])])),
        automaticLearning:readinessFlag(value?.readiness?.automaticLearning),notifications:readinessFlag(value?.readiness?.notifications),
        focusedChat:readinessFlag(value?.readiness?.focusedChat),singleSidedLP:readinessFlag(value?.readiness?.singleSidedLP),defiDecisions:readinessFlag(value?.readiness?.defiDecisions),lpRangeChoice:readinessFlag(value?.readiness?.lpRangeChoice),lpRangeComparisons:readinessFlag(value?.readiness?.lpRangeComparisons),
        groundedChat:readinessFlag(value?.readiness?.groundedChat),chatAvailable:readinessFlag(value?.readiness?.chat),openaiVerified:readinessFlag(value?.readiness?.openaiVerified),
        openaiKeyPresent:readinessFlag(value?.readiness?.openaiKey),recentTick:readinessFlag(value?.readiness?.recentTick)}:{}),
      ...(Object.keys(sourceFailures).length?{sourceFailures}:{}),
      ...(Object.keys(remainingBlocks).length?{remainingBlocks}:{}),
      ...(Array.isArray(value?.health?.notes)&&value.health.notes.length?{noteCategories:[...new Set(value.health.notes.map(note=>failureCategory(String(note))))]}:{}),
      ...(path==='/api/vkat?view=compounding'&&validCompounds(value)?{
        compoundDays:value.days.length,ratioDays:value.days.filter((_,i)=>value.rates?.[i]&&value.rates[i+1]).length,
        mcpMatches:value.days.reduce((n,d)=>n+d.mcp,0),
        compoundEvents:value.days.reduce((n,d)=>n+d.count,0)}:{}),
      ...(path==='/api/vkat?view=revenue'&&Array.isArray(value?.sources)?{
        revenueDaysOf30:Object.fromEntries(value.sources.filter(s=>['swap','perps','vault_bridge','sequencer'].includes(s?.id))
          .map(s=>[s.id,Number.isInteger(s.periods?.[30]?.coveredDays)?s.periods[30].coveredDays:null])),
        revenueComplete:value.status==='complete'}:{}),
      ...(Array.isArray(value?.fee_pools)?{poolCoverage:{pairs:new Set(value.fee_pools.map(p=>p.pairKey)).size,expected:value.expected_pair_count,partialFeeReadings:value.fee_pools.filter(p=>p.status!=='fresh').length,
        incompleteRanges:value.fee_pools.filter(p=>[7,14,21,30].some(d=>!p.recent?.[d]?.complete)).length}}:{}),
    };
  }catch(error){return {path,status:0,ok:false,reason:failureCategory(String(error))};}
}

export async function probeWithRecovery(path,{attempts=8,pause=ms=>new Promise(r=>setTimeout(r,ms)),...options}={}){
  const chain=['base','bnb'].find(key=>path===historyUni(key)),guide=guideChain(path);
  let result,previousGap=Infinity,stalled=0;
  for(let attempt=0;attempt<attempts;attempt++){
    result=await probe(path,options);
    if(result.ok||attempt+1===attempts)return result;
    const failures=Object.values(result.sourceFailures||{});
    if(guide&&result.remainingBlocks?.[guide]){
      // Allow another short pass only while the verified prefix grows.
      if(result.remainingBlocks[guide]>=previousGap||failures.some(reason=>!['budget_exhausted','timeout','rate_limited','log_range_limit','source_http_400'].includes(reason)))return result;
      previousGap=result.remainingBlocks[guide];
    }else if(chain){
      // A timed-out later batch can still leave a verified prefix. Resume
      // only a real gap, never a changed receipt, missing price or denied RPC.
      const gap=result.remainingBlocks?.[chain];
      if(!gap||failures.some(reason=>!['reading_budget','timeout','rate_limited'].includes(reason)))return result;
      stalled=gap<previousGap?0:stalled+1;
      if(stalled>=2)return result;
      previousGap=gap;
    }else if(path===liveUni||guide){
      if(attempt>=1||!failures.length||failures.some(reason=>!['budget_exhausted','timeout','rate_limited','stale_chain','source_unavailable','contract_read_failed'].includes(reason)))return result;
    }else if(path==='/api/lpbook?view=base-portfolio'||path==='/api/vkat?view=compounding'){
      // Allow a second, independent read after a transient RPC failure.
      // A partial valuation must pass the full check on the next request.
      const missingQuote=path==='/api/vkat?view=compounding'&&result.compoundDays===7&&result.reason==='incomplete_reading';
      if(attempt>=1||(!missingQuote&&!['timeout','rate_limited'].includes(result.reason)))return result;
    }else if(result.reason!=='history_backlog')return result;
    await pause(failures.includes('rate_limited')?10000:5000);
  }
  return result;
}

export async function waitForShell(expected,{origin=WEBSITE,fetcher=fetch,attempts=36,delayMs=10000,
  pause=ms=>new Promise(r=>setTimeout(r,ms)),onAttempt=()=>{}}={}){
  for(let attempt=0;attempt<attempts;attempt++){
    try{
      const response=await fetcher(origin+'/sw.js?t='+Date.now(),{signal:AbortSignal.timeout(8000),cache:'no-store',redirect:'manual'});
      const text=await response.text(),found=text.match(/CACHE_VERSION\s*=\s*['"](tiger-v\d+)['"]/)?.[1],ok=response.ok&&found===expected;
      onAttempt({path:'/sw.js',status:response.status,ok,...(found?{observedVersion:found}:{}),...(!ok?{reason:response.ok?'release_not_active':failureCategory(text)}:{})},attempt);
      if(ok)return true;
    }catch(error){onAttempt({path:'/sw.js',status:0,ok:false,reason:failureCategory(String(error))},attempt);}
    if(attempt+1<attempts)await pause(delayMs);
  }
  return false;
}

// Read-only, signed-out check. No login, access key, question or paid request.
export async function verifySignIn({origin=WEBSITE,fetcher=fetch}={}){
  const path='/api/agent-investor';
  try{
    const res=await fetcher(origin+path,{method:'POST',redirect:'manual',cache:'no-store',
      signal:AbortSignal.timeout(10000),headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({action:'conversation'})});
    const denied=await res.json();
    const ok=res.status===401 && !res.headers.has('set-cookie') && res.headers.get('cache-control')?.includes('no-store')===true
      && typeof denied?.error==='string' && Object.keys(denied).length===1;
    return {path,status:res.status,signInRequired:ok,ok};
  }catch{return {path,signInRequired:false,ok:false};}
}

// Only read static assets and public readiness. A GET never calls OpenAI.
export async function verifyChatRelease({origin=WEBSITE,fetcher=fetch,attempts=25,waitForDialogue=false,
  pause=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  let page=false,service;
  const read=async path=>{
    const res=await fetcher(origin+path,{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(7000)});
    return res.ok?res.text():'';
  };
  for(let i=0;i<attempts;i++){
    if(!page)try{
      const html=await read('/agent.html');
      const module=html.includes('id="chatPanel"')&&html.includes('id="bell"')&&html.includes('id="notifications"')&&
        !html.includes('id="tabLearning"')&&!html.includes('id="answerMode"')&&!html.includes('id="analystFocus"')&&html.includes('agent.js?v=254')&&await read('/investor-chat.mjs?v=254');
      page=!!module&&module.includes('export function installChat');
    }catch{}
    service=await probe(agentStatus,{origin,fetcher,timeoutMs:8000});
    if(page&&service.chatAvailable&&service.groundedChat&&service.focusedChat&&service.singleSidedLP&&service.defiDecisions&&service.lpRangeChoice&&service.lpRangeComparisons&&service.automaticLearning&&service.notifications&&service.reviewInputs===true&&
       (!waitForDialogue||typeof service.lpCheck?.complete==='boolean'))break;
    if(i+1<attempts)await pause(15000);
  }
  return {path:'/agent.html',chatPage:page,groundedChat:service?.groundedChat===true,service:service?.chatAvailable===true,owner:service?.ownerConfigured===true,
    keyPresent:service?.openaiKeyPresent===true,openaiVerified:service?.openaiVerified??null,lpCheck:service?.lpCheck,
    focusedChat:service?.focusedChat===true,singleSidedLP:service?.singleSidedLP===true,defiDecisions:service?.defiDecisions===true,lpRangeChoice:service?.lpRangeChoice===true,lpRangeComparisons:service?.lpRangeComparisons===true,reviewInputs:service?.reviewInputs??null,
    automaticLearning:service?.automaticLearning===true,notifications:service?.notifications===true,
    ok:page&&service?.ok===true&&service.chatAvailable===true&&service.groundedChat===true&&service.focusedChat===true&&service.singleSidedLP===true&&service.defiDecisions===true&&service.lpRangeChoice===true&&service.lpRangeComparisons===true&&service.automaticLearning===true&&service.notifications===true};
}

export function reportProbe(result,{log=console.log,actions=process.env.GITHUB_ACTIONS==='true',level}={}){
  const text=JSON.stringify(result);log(text);
  if(actions)log('::'+(level||(result.ok?'notice':'error'))+' title=Cloudflare refresh::'+text.replace(/%/g,'%25').replace(/\r/g,'%0D').replace(/\n/g,'%0A'));
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const source=await readFile(new URL('../sw.js',import.meta.url),'utf8'),version=source.match(/CACHE_VERSION\s*=\s*['"]([^'"]+)/)?.[1];
  let lastShell;const checks=[];
  const ready=!!version&&await waitForShell(version,{onAttempt:(result,attempt)=>{lastShell=result;if(attempt===0)reportProbe(result,{actions:false});}});
  checks.push(lastShell||{path:'/sw.js',status:0,ok:false,reason:'missing_source_version'});
  reportProbe(checks[0],{actions:false});
  let failed=!ready;
  const firstTickDeadline=Date.now()+310000;
  // The public and private Workers deploy independently. Check both without
  // starting an owner session or spending any of the monthly allowance.
  const chatCheck=ready&&WEBSITE===VERIFICATION_WEBSITES[0]?
    verifyChatRelease({attempts:10}).then(result=>{
      reportProbe(result,{level:result.ok&&result.reviewInputs!==true?'warning':undefined});
      return result;
    }):null;
  for(const [path]of CHECKS){const result=await probeWithRecovery(path);checks.push(result);reportProbe(result,{actions:false});failed||=!result.ok;}
  // The web release can finish before the private service or its first Cron tick.
  const index=checks.findIndex(c=>c.path===agentStatus);
  if(index>=0&&checks[index].recentTick!==true){
    const refreshed=await probe(agentStatus);
    if(refreshed.status===200||checks[index].status!==200)checks[index]=refreshed;
    failed=checks.some(c=>!c.ok);
  }
  if(chatCheck){
    const chat=await chatCheck;
    checks.push(chat);
    const access=await verifySignIn();
    checks.push(access);
    reportProbe(access);
    // A later run may be outside the 24-hour proof window. Report it as
    // unverified without treating an optional provider as a website outage.
    if(!chat.ok||!access.ok)failed=true;
    const finalStatus=await probe(agentStatus);
    if(finalStatus.status===200)checks[index]=finalStatus;
  }
  // Only the initial deployment needs to await its first independent tick.
  // A new repository file can be newer than a successful scheduled replay.
  const lpIndex=checks.findIndex(c=>c.path==='/lpbook.json');
  if(ready&&checks[lpIndex]?.snapshot==='repository'&&!checks[lpIndex].automaticAt){
    while(Date.now()<firstTickDeadline){
      await new Promise(resolve=>setTimeout(resolve,20000));
      const latest=await probe('/lpbook.json',{timeoutMs:8000});
      if(latest.automaticAt){
        checks[lpIndex]=latest;
        failed=checks.some(c=>!c.ok);
        break;
      }
    }
    if(!checks[lpIndex].automaticAt)reportProbe({path:'/lpbook.json',reason:'first_automatic_reading_pending'},{level:'warning'});
  }
  reportProbe({ok:!failed,checks},{level:failed?'error':'notice'});
  if(failed)process.exitCode=1;
}
