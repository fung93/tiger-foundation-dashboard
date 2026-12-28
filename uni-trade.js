import {fetchUniJSON} from './uni-refresh.mjs?v=190';
import {uniTradeOverview} from './uni-accounting.mjs?v=188';
import {replayUniStrategy,valueUniStrategy,validateUniStrategy} from './uni-strategy-core.mjs?v=189';
const $=id=>document.getElementById(id),TOKENS={base:'0xc3de830ea07524a0761646a6a4e4be0e114a3c83',bnb:'0xbf5140a22578168fd562dccf235e5d43a02ce9b1'};
let lp=null,lastLP=null,lpBusy=false,
 strategy=null,verifiedBook=null,strategyReplay=null,strategyBusy=false,strategyRetry=null,lastStrategyTotals=null,lastStrategyAt=null,totalsCurrent=false,
 market=null,savedQuotes={},marketBusy=false;
const failures=new Map();
let retrySince=null,previousHealth='',previousLPWarning=false;
const offline=()=>window.navigator?.onLine===false;
const paused=source=>document.hidden||offline()||failures.get(source)?.until>Date.now();
function interrupted(errors){
 const messages=Object.values(errors||{});
 return messages.length>0&&messages.every(e=>/HTTP (403|429|5\d\d)|timed? ?out|reading (budget|limit)|rate.?limit|too many requests/i.test(e));
}
function missed(source,startedAt,temporary=false){
 // Avoid flooding an unavailable provider. Healthy sources keep their own cadence.
 // Space request starts, so a slow response doesn't cost another polling cycle.
 const attempts=temporary?(failures.get(source)?.attempts||0)+1:0;
 const delay=attempts<3?0:attempts===3?10000:20000;
 failures.set(source,{attempts,until:startedAt+delay});
 // A brief retry is only for interrupted reads after a live calculation.
 // Missing evidence, changed holdings and saved snapshots get no grace period.
 if(!temporary)retrySince=null;
 else if(totalsCurrent&&retrySince===null)retrySince=Date.now();
}
const money=n=>{if(!Number.isFinite(n))return '—';const value=Math.abs(n)<.005?0:n;return (value<0?'-$':'$')+Math.abs(value).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});};
const num=n=>Number.isFinite(n)?n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—',
 esc=LPCards.esc,chainName=c=>c==='bnb'?'BNB Chain':'Base';
const when=ts=>new Date(ts*1000).toLocaleString(window.TFI18n?.getLanguage()==='zh-CN'?'zh-CN':'en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const json=(url,timeoutMs)=>fetchUniJSON(url,{timeoutMs});
function validQuote(chain,quote){
 return Object.hasOwn(TOKENS,chain)&&Number.isFinite(quote?.priceUsd)&&quote.priceUsd>0
  &&Number.isSafeInteger(quote.ts)&&quote.ts>0&&Number.isSafeInteger(quote.block)&&quote.block>=0;
}
function validMarket(v){
 if(v?.schemaVersion!=='uni-market-view-v1'||!v.quotes||!Array.isArray(v.wallets)||typeof v.complete!=='boolean'||!v.errors)return false;
 if(!Object.entries(v.quotes).every(([chain,q])=>validQuote(chain,q)))return false;
 const owners=new Set(),balances=new Set();
 for(const w of v.wallets){
  const quote=v.quotes[w?.chain];
  if(!quote||!/^0x[0-9a-f]{40}$/.test(w.owner)||!/^\d+$/.test(w.raw)||!Number.isFinite(w.uni)||w.uni<0
   ||!Number.isFinite(w.valueUsd)||w.valueUsd<0||w.ts!==quote.ts||w.block!==quote.block)return false;
  owners.add(w.owner);balances.add(w.chain+':'+w.owner);
 }
 return balances.size===v.wallets.length&&(!v.complete||Object.keys(v.quotes).length===2&&balances.size===4&&owners.size===2&&!Object.keys(v.errors).length);
}
// Average price and net capital must use the same verified receipts. A
// separate table cache can retain provisional rows after the ledger catches up.
function displayTrade(){
 const wallets=market?.wallets||[],owners=verifiedBook?.wallets??[...new Set(wallets.map(w=>w.owner))];
 const trades=strategyReplay?verifiedBook.events.filter(e=>e.trade).map(e=>({
  id:e.id,chain:e.chain,side:e.trade.side,verified:e.trade.verified,usd:e.trade.usd,uni:Number(BigInt(e.trade.raw))/1e18
 })):undefined;
 return {book:{wallets:owners},trades,quotes:market?.quotes,wallets};
}
function uniLPState(view){
 const status=LPCards.readingState(view),records=view?.uni?.positions;
 const complete=view?.uni?.complete===true&&Array.isArray(records)&&Array.isArray(view.position_data)&&Array.isArray(view.position_metrics)&&records.filter(p=>p.status==='open').every(p=>{
  const data=view.position_data.find(d=>d.chain===p.chain&&String(d.id)===String(p.id)&&d.owner===p.owner),metric=view.position_metrics.find(m=>m.key===p.key);
  return data?.status==='observed'&&metric?.complete===true&&Number.isFinite(data.principalUsd)&&Number.isFinite(metric.unclaimedUsd);
 });
 // This scope only reads Base. Other chains can legitimately have unread positions.
 const baseGap=Number(view?.health?.behind?.base)>0||Object.keys(view?.health?.errors||{}).some(k=>/^base(?: |$)/i.test(k));
 return {...status,partial:!complete||baseGap};
}
function interruptedLP(view){
 // An HTTP 200 can still contain an upstream 429. A known change in
 // ownership, liquidity or position coverage must surface immediately.
 const errors=view.health?.errors,records=view.uni?.positions;
 if(!lastLP||!interrupted(errors)||!Object.keys(errors).some(k=>/^base(?: |$)/i.test(k))
    ||Number(view.health.behind?.base)>0||!Array.isArray(records)||records.length!==lastLP.uni.positions.length)return false;
 return records.every(p=>{
  const old=lastLP.uni.positions.find(row=>row.key===p.key);
  if(!old||old.owner!==p.owner||old.status!==p.status)return false;
  const liquidity=source=>source.position_data?.find(d=>d.chain===p.chain&&String(d.id)===String(p.id))?.raw?.liquidity;
  const current=liquidity(view);
  return current==null||current===liquidity(lastLP);
 });
}
const fresh=ts=>Number.isFinite(ts)&&ts>0&&Date.now()/1000-ts<=180&&ts<=Date.now()/1000+30;
function healthMessage({prices,positions,cash,zh}){
 const reasons=[];
 if(offline())reasons.push('Offline');
 else{
  if(failures.has('market')||market&&!prices)reasons.push(zh?'正在核实价格和钱包余额':'Checking prices and wallets');
  if(failures.has('lp')||lp&&!positions)reasons.push(zh?'正在核实 LP 仓位':'Checking LP positions');
  if(failures.has('cash')||strategy&&!cash)reasons.push(zh?'正在核实资金历史':'Checking cash history');
 }
 if(!reasons.length)reasons.push(zh?'正在核对持仓和资金历史':'Matching holdings to cash history');
 if(lastStrategyTotals)return reasons.join(' · ')+' · Last verified reading · '+when(lastStrategyAt)+' MYT';
 if(!offline()&&failures.has('cash')){
  if(strategy?.complete===false&&!Object.keys(strategy.errors||{}).length)
   return 'Strategy cash history is syncing. Prices and LP cards refresh independently.';
  return 'Strategy cash history could not be verified yet. Retrying automatically.';
 }
 return reasons.join(' · ');
}
function stamp(){
 const dates=Object.values(market?.quotes??savedQuotes).map(q=>q.ts),priceAt=dates.length?Math.min(...dates):0;
 const prices=market?.complete&&!failures.has('market')&&dates.length===2&&dates.every(fresh);
 const positions=lp&&!failures.has('lp')&&LPCards.readingState(lp).fresh;
 const cash=strategy?.complete&&!failures.has('cash')&&Object.values(verifiedBook.chains).every(s=>fresh(s.ts));
 const complete=prices&&positions&&cash&&totalsCurrent&&fresh(lastStrategyAt)&&!offline();
 const loading=!failures.size&&(!market||!lp||!strategy);
 const retrying=!offline()&&retrySince!==null&&Date.now()-retrySince<12000
   &&Date.now()/1000-lastStrategyAt<=90&&failures.size>0;
 const zh=window.TFI18n?.getLanguage()==='zh-CN';
 let status='LOADING';
 if(offline())status='Offline';
 else if(complete)status='LIVE';
 else if(retrying)status=zh?'更新中':'UPDATING';
 else if(loading&&!market&&priceAt)status='STALE';
 else if(!loading)status=prices?'PARTIAL':priceAt?'STALE':'UNAVAILABLE';
 // A newer price cannot advance the displayed time of retained totals.
 const ts=lastStrategyAt||priceAt;
 const box=$('stamp');
 box.className=complete?'stamp':retrying||status==='LOADING'?'stamp updating':'stamp stale';
 box.innerHTML='<span class="dot"></span><span class="st">'+status+'</span><br>'+(ts?new Date(ts*1000).toLocaleTimeString('en-GB',{timeZone:'Asia/Kuala_Lumpur',hour12:false}):'—');
 box.title=ts?when(ts)+' MYT':'';
 const message=complete||retrying||loading&&!offline()?'':healthMessage({prices,positions,cash,zh});
 if(message!==previousHealth){
  $('strategyHealth').textContent=message;
  $('strategyHealth').classList.toggle('on',!!message);
  previousHealth=message;
 }
 const warning=!!lp&&!retrying&&!positions;
 if(warning!==previousLPWarning){
  $('lpHealth').textContent=warning?'Could not refresh every LP reading. Previous figures keep their original reading time.':'';
  previousLPWarning=warning;
 }
}
function renderPrice(){
 const quotes=market?.quotes??savedQuotes;
 $('uniCurrentPrice').textContent=money((quotes.base||quotes.bnb)?.priceUsd);
}
function render(){renderPrice();renderLP();renderTotals();}
function renderTotals(){
 const display=displayTrade(),view=lp||lastLP,
  overview=uniTradeOverview({trade:display,lpView:view});
 $('uniPrice').textContent=money(overview.averageBuyPriceUsd);
 $('uniHeld').textContent=num(overview.heldUni);
 $('uniHeldDetail').textContent='Wallet '+num(overview.walletUni)+' · LP '+num(overview.lpUni);
 let record=null;
 const marketTimes=[...Object.values(display.quotes||{}).map(q=>q.ts),Date.parse(view?.generated)/1000];
 const cashTimes=Object.values(verifiedBook?.chains||{}).map(s=>s.ts);
 const liveCash=!!strategy?.complete&&strategy.book===verifiedBook&&!failures.has('cash')&&cashTimes.every(fresh);
 // A saved cash ledger can support a dated initial reading only when today's
 // wallet quantities and every open LP still reconcile to that exact ledger.
 if(strategyReplay&&(liveCash||!lastStrategyTotals&&failures.has('cash'))&&market?.complete&&view
    &&marketTimes.length===3&&marketTimes.every(fresh)&&uniLPState(view).fresh&&!failures.has('market')&&!failures.has('lp'))try{
  if(display.wallets.some(w=>BigInt(w.raw)>0n&&!verifiedBook.chains[w.chain]))throw Error('Missing strategy network');
  if(!liveCash)for(const w of strategyReplay.wallets.filter(w=>w.symbol==='UNI')){
   const current=display.wallets.find(x=>x.chain===w.chain&&x.owner===w.owner);
   if(!current||BigInt(current.raw)!==BigInt(w.quantity))throw Error('Wallet quantity changed');
  }
  record=valueUniStrategy(strategyReplay,{trade:display,lpView:view});
  lastStrategyTotals=record;lastStrategyAt=Math.min(...cashTimes,...marketTimes);
 }catch{/* Keep the previous complete calculation while independent readers catch up. */}
 totalsCurrent=liveCash&&!!record&&Number.isFinite(overview.heldUni);
 if(!failures.size)retrySince=null;
 record||=lastStrategyTotals;
 const label=(name,n)=>'<span>'+name+'</span> <span>'+esc(money(n))+'</span>';
 const extra=(name,n)=>n>.004?' <span class="uni-extra">· '+label(name,n)+'</span>':'';
 $('uniCapital').textContent=money(record?.capitalUsd);
 $('uniCapitalDetail').innerHTML=record?label('Original',record.originalUsd)+' · '+label('Added',record.addedUsd)+extra('Withdrawn',record.withdrawnUsd):'Reading strategy cash history…';
 $('uniWorth').textContent=money(record?.valueNowUsd);
 $('uniWorthDetail').innerHTML=record?label('Wallet',record.walletValueUsd)+' · '+label('LP',record.lpValueUsd)+' · '+label('Cash',record.cashUsd)+extra('Pending',record.pendingValueUsd):'Includes returned LP cash';
 $('uniPnl').textContent=money(record?.pnlUsd);$('uniPnl').className='uni-trade-value '+(record?.pnlUsd>.004?'up':record?.pnlUsd<-.004?'down':'');
 $('uniPnlDetail').innerHTML=record?label('Realized',record.realizedUsd)+' · '+label('Current',record.unrealizedUsd):'Realized + current';
 stamp();
 if($('uniPnlRecord').open)renderPnlRecord(record,lastStrategyAt);
}
function renderPnlRecord(record,observedAt){
 if(!record){$('uniPnlRecordBody').innerHTML='<p class="uni-trade-help">Reading strategy cash history…</p>';return;}
 const value=n=>'<span class="uni-pnl-amount '+(n>.004?'up':n<-.004?'down':'')+'">'+esc(money(n))+'</span>',
  line=(label,n,extra='')=>'<div class="uni-pnl-line '+extra+'"><span>'+label+'</span>'+value(n)+'</div>',
  row=(label,n,detail,attribute='')=>'<section class="uni-pnl-position" '+attribute+'><div class="uni-pnl-position-head"><strong>'+label+'</strong>'+value(n)+'</div><div class="uni-trade-help">'+detail+'</div></section>',
  name=p=>esc((p.pair||'UNI LP')+' #'+p.id);
 let current=record.currentPositions.map(p=>row(name(p),p.unrealizedUsd,esc(chainName(p.chain)),'data-position="'+esc(p.key)+'"')).join('');
 const otherCurrent=record.unrealizedUsd-record.currentPositions.reduce((sum,p)=>sum+p.unrealizedUsd,0);
 if(Math.abs(otherCurrent)>=.005)current+=row('<span>Wallet</span> / <span>Pending</span>',otherCurrent,'');
 let realized=record.positions.filter(p=>p.settledCostUsd>0||p.feesUsd>0).map(p=>row(name(p),p.realizedUsd,
  esc(chainName(p.chain))+' · <span>'+(p.closedTs?'Closed':'Settled portion')+'</span>','data-settled="'+esc(p.key)+'"')).join('');
 const sales=new Map();
 for(const s of record.settlements.filter(s=>!s.position)){const key=s.chain+':'+s.kind,entry=sales.get(key)||{chain:s.chain,kind:s.kind,usd:0};entry.usd+=s.usd;sales.set(key,entry);}
 realized+=[...sales.values()].map(s=>row('<span>'+(s.kind==='sale'?'UNI sale':'UNI withdrawal')+'</span>',s.usd,esc(chainName(s.chain)))).join('');
 $('uniPnlRecordBody').innerHTML='<div class="uni-pnl-totals">'+line('Realized P&L',record.realizedUsd)+line('Current P&L',record.unrealizedUsd)+line('Total P&L',record.pnlUsd,'uni-pnl-grand-total')+'</div>'
  +(current?'<h3>Current P&L</h3>'+current:'')
  +(realized?'<h3>Realized P&L</h3>'+realized:'')
  +(Number.isFinite(observedAt)?'<p class="uni-trade-help"><span>Last verified reading</span> · '+esc(when(observedAt))+' MYT</p>':'');
}
function renderLP(){
 const view=lp||lastLP;
 if(!view){$('uniLps').innerHTML='<div class="card uni-trade-empty">'+(failures.has('lp')?'Your current UNI LPs could not be verified.':'Reading your current UNI LPs…')+'</div>';return;}
 if(!Array.isArray(view.position_data)){$('uniLps').innerHTML='<div class="card uni-trade-empty">Your current UNI LPs could not be verified.</div>';return;}
 const canonical=view.position_data,ids=new Set(canonical.filter(p=>TOKENS[p.chain]&&[p.raw?.token0?.address?.toLowerCase(),p.raw?.token1?.address?.toLowerCase()].includes(TOKENS[p.chain])).map(p=>p.chain+':'+String(p.id).replace(/^#/,'')));
 const rows=(view.live||[]).filter(p=>ids.has(p.chain+':'+String(p.id).replace(/^#/,'')));
 $('uniLps').innerHTML=rows.length?LPCards.list(rows):'<div class="card uni-trade-empty">'+(uniLPState(view).partial?'Your current UNI LPs could not be verified.':'No current UNI LPs in the LP Book.')+'</div>';
 requestAnimationFrame(()=>LPCards.align($('uniLps')));
}
async function loadLP(){
 if(lpBusy||paused('lp'))return;
 lpBusy=true;
 const startedAt=Date.now();
 let received=false;
 try{
  const next=await json('/api/lpbook?scope=uni',15000);
  received=true;
  if(!next?.cards||!Array.isArray(next.live))throw Error('LP reading unavailable');
  const state=uniLPState(next);
  if(lastLP&&Date.parse(next.generated)<Date.parse(lastLP.generated))throw Error('Older LP reading');
  if(state.partial||!state.fresh){
   missed('lp',startedAt,state.fresh&&interruptedLP(next));
   lp=lastLP&&Date.now()-Date.parse(lastLP.generated)<300000?lastLP:next;
  }else{lp=lastLP=next;failures.delete('lp');}
 }catch{missed('lp',startedAt,!received);}finally{lpBusy=false;}
 renderLP();renderTotals();
}
function acceptCashBook(book){
 const replay=replayUniStrategy(book);
 if(Object.values(book.chains).some(s=>s.ts>Date.now()/1000+30))throw Error('Future cash reading');
 if(verifiedBook&&Object.entries(verifiedBook.chains).some(([k,s])=>!book.chains[k]||book.chains[k].cursor<s.cursor))
  throw Error('Older cash reading');
 verifiedBook=book;strategyReplay=replay;
}
async function loadSavedStrategy(){
 try{
  const snapshot=await json('/uni-strategy.json',8000);
  const prior=snapshot.complete===true?snapshot:snapshot.lastVerified;
  if(verifiedBook||prior?.complete!==true||Object.keys(prior.errors||{}).length
    ||JSON.stringify(prior.wallets)!==JSON.stringify(snapshot.wallets))return;
  acceptCashBook(prior);
  renderTotals();
 }catch{/* A missing or inconsistent checkpoint must never supply a cost. */}
}
async function loadStrategy(retries=3){
 if(strategyBusy||paused('cash'))return;
 clearTimeout(strategyRetry);
 strategyBusy=true;
 const startedAt=Date.now();
 let resume=false,received=false;
 try{
  const next=await json('/api/uni?view=strategy',30000);
  received=true;
  if(next?.schemaVersion!=='uni-strategy-view-v1'||typeof next.complete!=='boolean')throw Error('Invalid strategy reading');
  validateUniStrategy(next.book);
  if(next.complete&&Object.keys(next.errors||{}).length)throw Error('Incomplete strategy reading');
  if(next.complete){acceptCashBook(next.book);failures.delete('cash');}
  // A provider can fail after a verified prefix. Resume that progress even
  // with a transport error. A stalled reader returns to the normal interval.
  const progress=Object.entries(next.book.chains).some(([k,s])=>s.cursor<s.head&&s.cursor>(strategy?.book.chains[k]?.cursor??s.startBlock-1));
  const temporary=interrupted(next.errors);
  if(!next.complete)missed('cash',startedAt,temporary&&!progress);
  resume=!next.complete&&(progress||retries===3&&temporary);
  strategy=next;
 }catch{missed('cash',startedAt,!received);resume=retries===3;}finally{strategyBusy=false;}
 if(resume&&retries>0&&failures.get('cash')?.attempts<3)strategyRetry=setTimeout(()=>loadStrategy(retries-1),4000);
 renderTotals();
}
async function loadMarket(){
 if(marketBusy||paused('market'))return;
 marketBusy=true;
 const startedAt=Date.now();
 let received=false;
 try{
  const next=await json('/api/uni?view=market',9000);
  received=true;
  if(!validMarket(next))throw Error('Invalid current reading');
  if(Object.entries(next.quotes).some(([k,q])=>q.ts<market?.quotes?.[k]?.ts))throw Error('Older UNI quote');
  if(next.complete){market=next;failures.delete('market');}
  else{
   missed('market',startedAt);
   if(!market?.complete)market=next;
  }
 }catch{missed('market',startedAt,!received);}finally{marketBusy=false;}
 renderPrice();renderTotals();
}
async function loadSavedQuotes(){
 try{
  const snapshot=await json('/uni-pools.json',6000);
  if(market)return;
  for(const chain of Object.keys(TOKENS)){
   const source=snapshot.chains.find(c=>c.key===chain&&c.quoteComplete);
   const pool=snapshot.pools.filter(p=>p.chain===chain&&!p.retained&&p.at===source?.at&&p.block===source?.block)
    .sort((a,b)=>b.tvlUsd-a.tvlUsd)[0];
   const quote={priceUsd:pool?.price,block:pool?.block,ts:pool?.at};
   if(validQuote(chain,quote))savedQuotes[chain]=quote;
  }
  renderPrice();stamp();
 }catch{/* Live quotes are independent of the last saved pool reading. */}
}
window.addEventListener('tf-language-change',render);
$('uniPnlRecordBtn').addEventListener('click',()=>{renderPnlRecord(lastStrategyTotals,lastStrategyAt);$('uniPnlRecord').showModal();});
$('uniPnlRecordClose').addEventListener('click',()=>$('uniPnlRecord').close());
$('uniPnlRecord').addEventListener('click',event=>{if(event.target!==$('uniPnlRecord'))return;const rect=event.target.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)event.target.close();});
function refresh(){
 if(paused())return;
 stamp();loadMarket();loadLP();loadStrategy();
}
// Update server-side receipt coverage separately from the displayed cash
// book. Never substitute a feed price or a partial execution for its costs.
const walletChecks=['base','bnb'].map((chain,i)=>({chain,due:Date.now()+10000*(i+1),left:Infinity,failures:0}));
let checkingWallet=false;
async function refreshWalletHistory(){
 if(checkingWallet||paused())return;
 const poll=walletChecks.filter(p=>p.due<=Date.now()).sort((a,b)=>a.due-b.due)[0];
 if(!poll)return;
 checkingWallet=true;
 let delay=60000;
 try{
  const value=await json('/api/uni?view=history&chain='+poll.chain,21000);
  const coverage=value?.coverage?.[poll.chain],left=coverage?.remainingBlocks;
  if(value?.schemaVersion!=='uni-trade-feed-v1'||value.scope?.[0]!==poll.chain||!Number.isSafeInteger(left)||left<0)
   throw Error('Incomplete wallet coverage');
  const current=coverage.current&&left===0&&!value.errors?.[poll.chain]&&!value.errors?.[poll.chain+'_cost'];
  // A later window may time out after earlier intervals were committed.
  // Resume a moving cursor promptly, but back off when it stops moving.
  const progress=left>0&&left<poll.left&&(Number.isFinite(poll.left)||!value.errors?.[poll.chain]);
  poll.left=current?Infinity:left;
  if(current)poll.failures=0;
  else if(progress){poll.failures=0;delay=10000;}
  else throw Error('Wallet history pending');
 }catch{
  poll.failures=Math.min(3,poll.failures+1);
  delay=30000*2**(poll.failures-1);
 }finally{
  poll.due=Date.now()+delay;
  checkingWallet=false;
 }
}
render();refresh();loadSavedQuotes();loadSavedStrategy();
setInterval(refreshWalletHistory,10000);
// Complete market and LP responses cache for 3s, cash for 8–10s.
// The per-reader guards skip a tick whenever the previous request is still in flight.
setInterval(loadMarket,5000);setInterval(loadLP,5000);setInterval(loadStrategy,10000);setInterval(stamp,1000);
document.addEventListener('visibilitychange',refresh);
window.addEventListener('online',()=>{
 for(const failure of failures.values())failure.until=0;
 refresh();
});
window.addEventListener('offline',stamp);
window.addEventListener('pageshow',event=>{if(event.persisted)refresh();});
