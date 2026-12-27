import {buildUniFeeHistory,uniDefaultInput,uniEstimate,uniPoolLink,uniReadingStatus,validateUniSnapshot,mergeUniSnapshots,mergeUniPoolReading} from './uni-core.mjs?v=236';
import {fetchUniJSON} from './uni-refresh.mjs?v=190';
import {capturePrediction,comparePredictions,savedPredictions,STORAGE_KEY,MAX_SAVED} from './uni-predictions.mjs?v=236';
import {validSeries} from './uni-forecast.mjs?v=236';
import {periodButtons,setupComparison,drawComparison,scenarioNote} from './planner-guide.mjs';
import {periods,t} from './planner-kit.mjs';
let savedBook=null;
let market=null,marketBusy=false,storageFailed=false;
const $=id=>document.getElementById(id),states=new Map(),rows=new Map();
const REFRESH=10000,HISTORY_REFRESH=300000,CACHE='tf_uni_pools_v1';let feeHistory=null,feeHistoryBusy=false,busy=false,chains=[],lastError=false;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=v=>Number.isFinite(v)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(v):'—';
const feeMoney=v=>Number.isFinite(v)?(v>0&&v<.000001?'<$0.000001':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:v>0&&v<.01?6:2}).format(v)):'—';
const compact=v=>Number.isFinite(v)?'$'+new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2}).format(v):'—';
const number=v=>Number.isFinite(v)?new Intl.NumberFormat('en-US',{maximumFractionDigits:6}).format(v):'—';
const price=v=>Number.isFinite(v)?new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumSignificantDigits:7}).format(v):'—';
const percent=v=>Number.isFinite(v)?v>0&&v<.0001?'<0.01%':(v*100).toLocaleString('en-US',{maximumFractionDigits:2})+'%':'—';
const time=ts=>new Date(ts*1000).toLocaleString('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',hour12:false})+' MYT';
function validPool(p){return p&&['base','bnb'].includes(p.chain)&&p.id===p.chain+':'+p.pool&&/^0x[0-9a-f]{40}$/.test(p.pool)&&p.price>0&&Number.isFinite(p.price)&&p.at>0&&p.token0&&p.token1&&[0,1].includes(p.baseIndex);}
function state(p){if(!states.has(p.id))states.set(p.id,{open:false,input:null,anchor:null,anchorEdited:false});return states.get(p.id);}
const reading=p=>uniReadingStatus(p,{now:Date.now()/1000,liveFailed:lastError});
// A live price must not refresh the clock of an older fee or volume window.
// Allow one missed five-minute poll while the next verified tail is loading.
const currentHistory=p=>[p.feeWindow?.toTs,p.tradingWindow?.toTs].every(ts=>
  Number.isFinite(ts)&&Date.now()/1000-ts<=2*HISTORY_REFRESH/1000);
function accept(value,{saved=false}={}){
  if(value?.schemaVersion!==1||!Array.isArray(value.chains)||!Array.isArray(value.pools))throw Error('Invalid pool response');
  if(value.chains.length!==2||new Set(value.chains.map(c=>c.key)).size!==2||value.chains.some(c=>!['base','bnb'].includes(c.key)||!['fresh','partial','unavailable'].includes(c.status))||value.pools.some(p=>!validPool(p)))throw Error('Incomplete pool response');
  const incoming=new Set(value.pools.filter(validPool).map(p=>p.id));
  for(const [id,old] of rows){const source=value.chains.find(c=>c.key===old.chain);if(!incoming.has(id)){if((source?.status==='fresh'||source?.quoteComplete)&&source.at>=old.at)rows.delete(id);else if(source?.status==='unavailable'||source?.at>=old.at)old.retained=true;}}
  for(const p of value.pools){if(!validPool(p))continue;const old=rows.get(p.id),next=mergeUniPoolReading(old,p);
    rows.set(p.id,{...next,retained:old?.at>p.at?old.retained:saved?(old?.at===p.at?old.retained:true):!!p.retained});}
  chains=value.chains.map(c=>{const old=chains.find(v=>v.key===c.key);return old?.at>c.at&&c.at>0?old:c;});
  if(!saved)try{localStorage.setItem(CACHE,JSON.stringify({schemaVersion:1,chains,pools:[...rows.values()]}));}catch{}
}
function poolCard(p){
  const id='uni-'+p.chain+'-'+p.pool.slice(2),s=state(p),card=document.createElement('article');card.className='card pool-card uni-pool';card.id=id;
  card.innerHTML=`<button class="pool-head" aria-expanded="false" aria-controls="${id}-body"><div class="pool-name"><h3>UNI / ${esc(p.stable)}</h3><span class="uni-pill">${percent(p.fee/1e6)}</span><span class="uni-chain">${esc(p.chainName)} · Uniswap V3</span></div><div class="pool-figs"><div><div class="metric-label">Pool TVL</div><div class="pool-fig" data-read="tvl"></div></div><div><div class="metric-label">Volume · 24h</div><div class="pool-fig" data-read="volume"></div></div><div><div class="metric-label">LP fees · 24h</div><div class="pool-fig" data-read="fees"></div></div><div><div class="metric-label">Pool fee APR · 24h</div><div class="pool-fig apr" data-read="apr"></div></div></div><svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
  <div class="pool-body" id="${id}-body" hidden><div class="pool-context" data-read="reading"></div>
  <fieldset class="uni-step"><legend>Step 1 · What are you starting with?</legend><div class="mode-options">
  <label class="mode-option"><input type="radio" name="${id}-mode" value="uni"><strong>Single sided UNI</strong><span>Enter your starting amount in UNI.</span></label>
  <label class="mode-option"><input type="radio" name="${id}-mode" value="stable"><strong>Single sided stablecoin</strong><span>Enter your starting amount in ${esc(p.stable)}.</span></label>
  <label class="mode-option"><input type="radio" name="${id}-mode" value="balanced"><strong>Balance</strong><span>Enter the combined value of both tokens in USD.</span></label>
  </div><p class="mode-hint" data-read="modeHint">Choose an option to set your price range.</p></fieldset>
  <fieldset class="uni-step" data-step="2" hidden><legend>Step 2 · Choose your price range</legend><div class="uni-current" data-read="current"></div><div class="uni-inputs"><label><span data-read="amountLabel"></span><input type="number" min="0" step="any" inputmode="decimal" data-input="amount"></label><label><span>Minimum price · ${esc(p.stable)} per UNI</span><input type="number" min="0" step="any" inputmode="decimal" data-input="lowerPrice"></label><label><span>Maximum price · ${esc(p.stable)} per UNI</span><input type="number" min="0" step="any" inputmode="decimal" data-input="upperPrice"></label></div><div class="pl-period-label" data-i18n-skip><span class="pl-en">Forecast period</span><span class="pl-zh">估算时长</span></div>${periodButtons()}<div class="uni-result" aria-live="polite"></div><details data-i18n-skip class="pl-compare"></details></fieldset>
  <div class="uni-actions" hidden><button type="button" class="uni-link">Copy pool link</button><small class="copy-status" role="status">Copy the link, then paste it in your browser.</small><input class="copy-fallback" aria-label="Pool link to copy" readonly hidden></div></div>`;
  card.querySelector('.pool-head').addEventListener('click',()=>{s.open=!s.open;expand(card,s);if(s.open&&rows.has(p.id))updateResult(card,rows.get(p.id),s);});
  card.querySelectorAll('input[type=radio]').forEach(r=>r.addEventListener('change',()=>{if(!r.checked)return;s.input=uniDefaultInput(rows.get(p.id),r.value);s.anchor=r.value==='uni'?'lowerPrice':r.value==='stable'?'upperPrice':null;s.anchorEdited=false;setInputs(card,s);queueQuote(s);updateCard(card,rows.get(p.id));}));
  card.querySelectorAll('[data-input]').forEach(input=>input.addEventListener('input',()=>{if(!s.input)return;s.input[input.dataset.input]=Number(input.value);if(s.anchor===input.dataset.input)s.anchorEdited=true;queueQuote(s);updateResult(card,rows.get(p.id),s);}));
  card.querySelector('.uni-link').addEventListener('click',async()=>{s.pending=true;saveQuote(s);const status=card.querySelector('.copy-status'),field=card.querySelector('.copy-fallback'),link=uniPoolLink(p.chain,p.pool);
    try{await navigator.clipboard.writeText(link);field.hidden=true;status.textContent='Pool link copied. Paste it in your browser.';}
    catch{field.hidden=false;field.value=link;field.focus();field.select();status.textContent='Select and copy this link, then paste it in your browser.';}});
  setupComparison(card,s,changed=>{
    if(changed===true)queueQuote(s);
    if(rows.has(p.id))updateResult(card,rows.get(p.id),s);
  });
  expand(card,s);return card;
}
function expand(card,s){card.classList.toggle('open',s.open);card.querySelector('.pool-head').setAttribute('aria-expanded',String(s.open));card.querySelector('.pool-body').hidden=!s.open;}
function setInputs(card,s){for(const input of card.querySelectorAll('[data-input]')){const v=s.input[input.dataset.input];input.value=Number(v.toPrecision(9));s.input[input.dataset.input]=Number(input.value);}}
function forecastPanel(r,p){
  const f=r.forecast;
  if(!f?.expected)return '<p class="uni-result-note">More recent pool history is needed for a range forecast.</p>';
  const column=(key,label)=>`<div class="uni-scenario ${key}"><span>${label}</span><strong>${percent(f[key].apr)}</strong><span>${feeMoney(f[key].fees)}</span></div>`;
  const coverage=f.week?`Daily fee readings · ${f.week}/7 · ${f.month}/30`:'Verified swaps only';
  return `<section class="uni-forecast">
    <h4 data-i18n-skip>${t('APR and fees over','年化收益率和手续费 ·')} ${periods(f.hours)}</h4>
    <div class="uni-scenarios">${column('conservative','Conservative')}${column('expected','Expected')}${column('optimistic','Optimistic')}</div>
    <p class="uni-result-note">Estimated time in range <strong>${percent(f.timeInRange)}</strong> · ${r.inRange?'Chance of staying in range':'Chance of entering range'} <strong>${percent(f.probability)}</strong></p>
    <p class="uni-coverage">${coverage} · Days replayed · ${f.days} · ${f.liquidityAdjusted?'In-range liquidity samples · '+f.samples:'Current liquidity only'}</p>
    ${scenarioNote(p,r)}
    ${f.timeInRange===0?'<p class="uni-result-note">No sampled path entered this range. A future move still could.</p>':''}
  </section>`;
}
function readSaved(){
  try{return savedPredictions(localStorage.getItem(STORAGE_KEY),Date.now()/1000);}catch{return [];}
}
function showSaved(){
  const entries=comparePredictions(readSaved(),feeHistory);
  $('savedCount').textContent='· '+entries.length;
  $('clearSaved').hidden=!entries.length;
  $('savedRows').innerHTML=storageFailed?'<p>Browser storage is unavailable.</p>':!entries.length?'<p>Choose a deposit and range to save a forecast automatically.</p>':
    entries.map(({quote:q,match})=>{
      const [chain,,tier]=q.key.split(':');
      const comparison=(label,score)=>score?`<span>${label} · ${number(Number((score.days*24).toFixed(2)))} h · Expected ${feeMoney(score.expected)} · Earned ${feeMoney(score.earned)}</span>`:'';
      const result=match?`<span>${esc(match.id)}</span>${comparison('First day',match.first)}${comparison('Full holding',match.full)}`:
        '<span>Awaiting a verified match</span>';
      return `<div class="uni-saved-row"><strong>${chain==='base'?'Base':'BNB Chain'} · ${percent(Number(tier)/1e6)} · ${time(q.at)}</strong>
        <span>${money(q.capital)} · ${price(q.lowerPrice)}–${price(q.upperPrice)} · ${feeMoney(q.daily*(q.hours??24)/24)} / ${periods(q.hours??24)}</span>${result}</div>`;
    }).join('');
}
function saveQuote(s){
  clearTimeout(s.timer);
  if(!s.pending||!s.quote)return;
  s.pending=false;
  const saved=readSaved();
  const last=saved[0];
  if(last&&last.at===s.quote.at&&last.key===s.quote.key&&last.lo===s.quote.lo&&last.hi===s.quote.hi&&(last.hours??24)===s.quote.hours&&last.capital===s.quote.capital)return;
  try{
    localStorage.setItem(STORAGE_KEY,JSON.stringify([s.quote,...saved].slice(0,MAX_SAVED)));
    storageFailed=false;
  }catch{storageFailed=true;}
  showSaved();
}
function queueQuote(s){
  clearTimeout(s.timer);
  s.pending=true;
  s.timer=setTimeout(()=>saveQuote(s),750);
}
$('clearSaved').addEventListener('click',()=>{
  for(const s of states.values()){clearTimeout(s.timer);s.pending=false;}
  try{localStorage.removeItem(STORAGE_KEY);storageFailed=false;}catch{storageFailed=true;}
  showSaved();
});
window.addEventListener('tf-language-change',render);
window.addEventListener('storage',e=>{if(e.key===STORAGE_KEY)showSaved();});
window.addEventListener('pagehide',()=>states.forEach(saveQuote));
showSaved();
function updateResult(card,p,s){
  const out=card.querySelector('.uni-result');if(!s.input){out.innerHTML='';return;}
  const now=Math.floor(Date.now()/1000),r=uniEstimate(p,s.input,{now,history:feeHistory,market,hours:s.hours??24});
  const previous=s.quote;
  s.quote=capturePrediction(p,r,now);
  if(!previous&&s.quote&&s.pending)queueQuote(s);
  card.querySelector('.pl-compare').hidden=!!r.error;
  if(r.error){out.innerHTML=`<div class="uni-result-error" role="status">${esc(r.error)}</div>`;return;}
  const source=reading(p),earnings=r.activeFeesPerDay,apr=r.activeApr;
  const needsSwap=(s.input.mode==='stable'&&r.deposit.uni>0)||(s.input.mode==='uni'&&r.deposit.stable>0);
  const pnl=v=>Number.isFinite(v)?Math.abs(v)<.005?money(0):(v>=0?'+':'−')+money(Math.abs(v)):'—';
  const pnlTone=v=>Number.isFinite(v)&&Math.abs(v)>=.005?(v>0?'up':'down'):'';
  const cell=(label,value,tone='',hint='')=>`<div><div class="metric-label">${label}</div><div class="uni-result-value ${tone}">${value}</div>${hint?`<div class="uni-result-basis">${hint}</div>`:''}</div>`;
  const hours=s.hours??24,feeLabel=hours===24?'Estimated fees / day':'<span data-i18n-skip>'+t('Estimated fees','预计手续费')+' / '+periods(hours)+'</span>';
  out.innerHTML=`<div class="uni-result-grid">${cell('Upper edge P&amp;L',pnl(r.edges?.upper.pnlUsd),pnlTone(r.edges?.upper.pnlUsd))}${cell('Lower edge P&amp;L',pnl(r.edges?.lower.pnlUsd),pnlTone(r.edges?.lower.pnlUsd))}${cell(feeLabel,feeMoney(earnings===null?null:earnings*hours/24),'','While in range')}${cell('Estimated fee APR',percent(apr),'','While in range')}</div>
    ${r.inRange?'':`<p class="uni-result-note uni-current-earnings"><strong>At this price: ${feeMoney(r.feesPerDay)}/day · ${percent(r.apr)} APR.</strong> Waiting for price to enter your range.</p>`}
    ${forecastPanel(r,p)}
    <p class="uni-result-note"><strong>Required deposit</strong> · ${number(r.deposit.uni)} UNI + ${number(r.deposit.stable)} ${esc(p.stable)} · about ${money(r.capitalUsd)}.${needsSwap?' <span class="uni-swap-note">The estimate assumes a swap at the displayed price and excludes swap costs and slippage.</span>':''}</p>
    <p class="uni-result-note">Uniswap’s usable range: <strong>${price(r.range.lowerPrice)}–${price(r.range.upperPrice)} ${esc(p.stable)} per UNI</strong>. ${r.inRange?'Your position starts in range.':''}</p>
    <p class="uni-result-note">${source.recorded?'Using the recorded price from '+time(p.at)+'. ':''}${r.feeBasis?.history?'Adjusted using verified LP history. ':''}${r.feeBasis&&earnings!==null?`${r.feeBasis.method==='swap_fee_lower_bound'?'Conservative estimate from verified recent swaps':'Based on recorded fee growth'} from ${time(r.feeBasis.fromTs)} to ${time(r.feeBasis.toTs)}. ${r.forecast?.liquidityAdjusted?'Includes sampled liquidity inside your range.':'Uses current active liquidity.'}`:'A recent fee reading and active pool liquidity are needed to estimate income while in range.'}</p>
    <p class="uni-result-note">Edge P&amp;L excludes fees and transaction costs. Below the lower edge you hold UNI, so losses can grow if its price keeps falling.</p>`;
  drawComparison(card,s,p,r,{book:savedBook,history:feeHistory,market,now,current:source.live&&currentHistory(p),
    draw:()=>{if(rows.has(p.id))updateResult(card,rows.get(p.id),s);}});
}
function updateCard(card,p){
  card.dataset.liveQuote=String(reading(p).live);
  card.dataset.currentHistory=String(currentHistory(p));
  const s=state(p),put=(key,value)=>{card.querySelector(`[data-read="${key}"]`).textContent=value;};
  if(s.input&&s.anchor&&!s.anchorEdited){const field=card.querySelector(`[data-input="${s.anchor}"]`);if(document.activeElement!==field){field.value=Number(p.price.toPrecision(12));s.input[s.anchor]=Number(field.value);}}
  put('tvl',compact(p.tvlUsd));put('volume',compact(p.volume24hUsd));put('fees',feeMoney(p.fees24hUsd));put('apr',percent(p.apr));
  put('reading',`${reading(p).live?'Current reading':'Recorded reading'} · ${time(p.at)} · LP fees in the recorded day: ${feeMoney(p.fees24hUsd)}${p.tradingWindow?.toTs?' · Fee/volume period ends '+time(p.tradingWindow.toTs):''}`);
  put('current',`${reading(p).live?'Current price':'Recorded price'}: ${price(p.price)} ${p.stable} per UNI`);
  card.querySelector('[data-step="2"]').hidden=!s.input;
  card.querySelector('.uni-actions').hidden=!s.input;
  if(s.input){put('amountLabel',s.input.mode==='uni'?'Starting amount · UNI':s.input.mode==='stable'?`Starting amount · ${p.stable}`:'Total budget · USD');
    put('modeHint','Set any price range. The calculator shows which tokens you need at the displayed price.');}
  updateResult(card,p,s);
}
function render(){
  const selected=$('chainFilter').value,visible=[...rows.values()].filter(p=>selected==='all'||p.chain===selected).sort((a,b)=>b.tvlUsd-a.tvlUsd),container=$('pools');
  container.querySelector('.uni-empty')?.remove();
  for(const p of visible){let card=document.getElementById('uni-'+p.chain+'-'+p.pool.slice(2));if(!card){card=poolCard(p);container.append(card);}card.hidden=false;updateCard(card,p);}
  for(const card of container.querySelectorAll('.uni-pool')){
    card.hidden=!visible.some(p=>card.id==='uni-'+p.chain+'-'+p.pool.slice(2));
  }
  if(!visible.length){const empty=document.createElement('div');empty.className='card uni-empty';empty.textContent=lastError||!chains.length||chains.filter(c=>selected==='all'||c.key===selected).some(c=>c.status!=='fresh')?'Pool readings are unavailable. The page will retry automatically.':'No funded UNI/stablecoin V3 pool was found in the checked fee tiers.';container.append(empty);}
  const selectedChains=chains.filter(c=>selected==='all'||c.key===selected),statuses=visible.map(reading);
  $('chainStatus').textContent=selectedChains.map(c=>{const list=visible.filter(p=>p.chain===c.key),latest=list.reduce((n,p)=>Math.max(n,p.at),0);return `${c.name}: ${list.length?(list.some(p=>reading(p).quote&&!reading(p).ready)?'PARTIAL ':list.every(p=>reading(p).live&&currentHistory(p))?'updated ':'recorded ')+time(latest):c.status==='fresh'?'no funded pools':'waiting for a reading'}`;}).join(' · ');
  const missingNetworks=selectedChains.filter(c=>c.status!=='fresh'&&!visible.some(p=>p.chain===c.key&&reading(p).quote)).map(c=>c.name);
  const allReady=visible.length>0&&statuses.every(s=>s.ready)&&!missingNetworks.length,allLive=allReady&&statuses.every(s=>s.live)&&visible.every(currentHistory),anyQuote=statuses.some(s=>s.quote);
  const status=allLive?'LIVE':allReady?'RECORDED':anyQuote?'PARTIAL':visible.length?'STALE':'UNAVAILABLE',readAt=visible.length?Math.min(...visible.map(p=>p.at)):0;
  $('stamp').className='stamp'+(allLive?'':' stale');
  $('stamp').innerHTML=`${readAt?'<span class="dot" aria-hidden="true"></span>':''}<span class="st">${status}</span><br>${readAt?new Date(readAt*1000).toLocaleTimeString('en-GB',{timeZone:'Asia/Kuala_Lumpur',hour12:false}):'—'}`;
  const missingTotals=selectedChains.filter(c=>visible.some(p=>p.chain===c.key&&reading(p).quote&&!reading(p).totals)).map(c=>c.name);
  let warning='';
  if(!visible.length&&(lastError||missingNetworks.length))warning='Pool readings are unavailable. Retrying automatically.';
  else if(visible.length&&!anyQuote)warning='A newer pool reading is needed for estimates. Retrying automatically.';
  else if(missingNetworks.length)warning=missingNetworks.join(' and ')+' readings are unavailable. Available pools remain below.';
  else if(missingTotals.length)warning=missingTotals.join(' · ')+': Syncing recent LP history. Retrying automatically.';
  else if(visible.some(p=>reading(p).quote&&p.activeLiquidity>0&&!reading(p).fees))warning='Fee history is unavailable for some pools. Available figures remain below.';
  $('health').style.display=warning?'block':'none';$('health').textContent=warning;
  container.setAttribute('aria-busy','false');
}
async function refresh(){if(busy||document.hidden)return;busy=true;
  try{const value=await fetchUniJSON('/api/uni?view=live');validateUniSnapshot(value);accept(value);lastError=value.chains.every(c=>c.status==='unavailable');}
  catch{lastError=true;}finally{busy=false;render();}}
async function refreshFeeHistory(){if(feeHistoryBusy||document.hidden)return;feeHistoryBusy=true;
  try{const source=await fetchUniJSON('/lpbook.json',{timeoutMs:6000}),next=buildUniFeeHistory(source);if(!feeHistory||next.sourceAt>=feeHistory.sourceAt){savedBook=source;feeHistory=next;render();showSaved();}}
  catch{/* Keep verified history; its observations expire by their own dates. */}finally{feeHistoryBusy=false;}}
async function refreshMarket(){
  if(marketBusy||document.hidden)return;
  marketBusy=true;
  try{
    const next=await fetchUniJSON('/uni-pool-history.json',{timeoutMs:6000});
    if(next?.version!==1||!next.pools)return;
    const pools={...market?.pools};
    for(const [key,series] of Object.entries(next.pools)){
      if(validSeries(series)&&series.length&&series.at(-1)[0]>=(pools[key]?.at(-1)?.[0]??0))pools[key]=series;
    }
    market={version:1,pools};
    $('pools').dataset.history='loaded';
    render();
  }catch{/* The verified one-day estimate remains independent. */}
  finally{marketBusy=false;}
}
// Healthy networks keep their five-minute schedule. A missing day retries
// independently without blocking prices or duplicating a slow in-flight read.
const historyPolls=['base','bnb'].map(chain=>({chain,busy:false,timer:null,failures:0,remaining:Infinity}));
async function refreshHistory(poll){
  if(poll.busy||document.hidden)return;
  clearTimeout(poll.timer);poll.busy=true;
  const {chain}=poll;
  let progress=false,retry=false,throttled=false;
  try{
    const value=await fetchUniJSON('/api/uni?chain='+chain,{timeoutMs:50000});
    validateUniSnapshot(value);
    const source=value.chains.find(c=>c.key===chain),remaining=source?.remainingPoolBlocks;
    // A previous complete window can still be displayed while new logs
    // are pending. Keep retrying the missing tail on its own clock.
    retry=source?.status!=='fresh'||value.pools.some(p=>p.chain===chain&&(p.tradingRetained||p.feeHistoryRetained));
    throttled=['rate_limited','source_http_429','source_http_403'].includes(source?.historyReason);
    if(Number.isSafeInteger(remaining)&&remaining>0&&remaining<poll.remaining){
      poll.remaining=remaining;
      progress=true;
    }
    accept(mergeUniSnapshots({schemaVersion:1,checkedAt:Date.now()/1000,chains,pools:[...rows.values()]},value));
    render();
  }catch{retry=true;}
  finally{
    poll.busy=false;
    const pools=[...rows.values()].filter(p=>p.chain===chain);
    const missing=retry||(pools.length?pools.some(p=>!reading(p).fees||!reading(p).totals||!currentHistory(p))
      :!chains.some(c=>c.key===chain&&c.status==='fresh'));
    if(!missing)poll.remaining=Infinity;
    poll.failures=!missing?0:progress?1:Math.min(4,poll.failures+1);
    const delay=missing?Math.min(60000,(throttled?30000:REFRESH)*2**(poll.failures-1)):HISTORY_REFRESH;
    poll.timer=setTimeout(()=>refreshHistory(poll),delay);
  }
}
try{const saved=JSON.parse(localStorage.getItem(CACHE));if(saved){accept(saved,{saved:true});render();}}catch{}
fetchUniJSON('/uni-pools.json',{timeoutMs:6000}).then(value=>{validateUniSnapshot(value);const merged=mergeUniSnapshots({schemaVersion:1,checkedAt:Date.now()/1000,chains,pools:[...rows.values()]},value);if(value.pools.length){accept(merged,{saved:true});render();}}).catch(()=>{});
$('chainFilter').addEventListener('change',render);document.addEventListener('visibilitychange',()=>{if(!document.hidden){refresh();historyPolls.forEach(refreshHistory);refreshFeeHistory();refreshMarket();}});
refreshMarket();setInterval(refreshMarket,HISTORY_REFRESH);
refresh();refreshFeeHistory();setTimeout(()=>historyPolls.forEach(refreshHistory),1000);setInterval(refresh,REFRESH);setInterval(refreshFeeHistory,HISTORY_REFRESH);setInterval(()=>{if(!document.hidden)render();},15000);
