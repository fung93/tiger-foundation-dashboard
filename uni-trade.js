import {validUniTradeFeed,savedUniTradeFeed,mergeUniTradeFeeds} from './uni-history.mjs?v=216';
import {fetchUniJSON} from './uni-refresh.mjs?v=190';
import {uniTradeOverview} from './uni-accounting.mjs?v=188';
import {replayUniStrategy,valueUniStrategy,validateUniStrategy} from './uni-strategy-core.mjs?v=189';
const $=id=>document.getElementById(id),TOKENS={base:'0xc3de830ea07524a0761646a6a4e4be0e114a3c83',bnb:'0xbf5140a22578168fd562dccf235e5d43a02ce9b1'},KEY='tf_uni_trade_feed_v1';
let trade=null,lp=null,lastLP=null,tradeBusy=false,lpBusy=false,failedNetworks=[],lpFailed=false,
 strategy=null,strategyReplay=null,strategyBusy=false,strategyFailed=false,lastStrategyTotals=null,lastStrategyAt=null,totalsCurrent=false,
 market=null,savedQuotes={},marketBusy=false,marketFailed=false;
const money=n=>{if(!Number.isFinite(n))return '—';const value=Math.abs(n)<.005?0:n;return (value<0?'-$':'$')+Math.abs(value).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});};
const unitPrice=money;
const num=n=>Number.isFinite(n)?n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—',
 esc=LPCards.esc,chainName=c=>c==='bnb'?'BNB Chain':'Base';
const when=ts=>new Date(ts*1000).toLocaleString(window.TFI18n?.getLanguage()==='zh-CN'?'zh-CN':'en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const json=(url,timeoutMs=55000)=>fetchUniJSON(url,{timeoutMs});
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
function displayTrade(){
 if(!market)return trade;
 const owners=strategy?.book.wallets??[...new Set(market.wallets.map(w=>w.owner))];
 return {...trade,book:trade?.book??{wallets:owners},quotes:market.quotes,wallets:market.wallets,complete:market.complete&&!marketFailed};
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
function pendingCosts() {
 return trade?.trades.some(t=>!t.verified||!Number.isFinite(t.usd)||!Number.isFinite(t.price));
}
function currentHistory() {
 const selected=$('tradeNetwork').value;
 return (selected==='all'?Object.keys(TOKENS):[selected]).every(key=>{
  const row=trade?.coverage?.[key],age=Date.now()/1000-row?.checkedAt;
  return row?.current&&!failedNetworks.includes(key)&&age>=-30&&age<=180;
 });
}
function stamp(){
 const dates=Object.values(market?.quotes??savedQuotes).map(q=>q.ts),ts=dates.length?Math.min(...dates):0,
  fresh=market?.complete&&!marketFailed&&dates.length===2&&ts>0&&Date.now()/1000-ts<=180&&dates.every(t=>t<=Date.now()/1000+30);
 const complete=fresh&&currentHistory()&&!pendingCosts()&&totalsCurrent&&!strategyFailed&&!lpFailed
  &&Date.now()/1000-lastStrategyAt<=180&&uniLPState(lp||lastLP).fresh;
 const box=$('stamp');box.className='stamp'+(complete?'':' stale');box.innerHTML='<span class="dot"></span><span class="st">'+(complete?'LIVE':fresh?'PARTIAL':ts?'STALE':'LOADING')+'</span><br>'+(ts?new Date(ts*1000).toLocaleTimeString('en-GB',{timeZone:'Asia/Kuala_Lumpur',hour12:false}):'—');
 box.title=ts?when(ts)+' MYT':'';
}
function renderPrice(){
 const quotes=market?.quotes??savedQuotes;
 $('uniCurrentPrice').textContent=money((quotes.base||quotes.bnb)?.priceUsd);
 stamp();
}
function renderHistory(){
 const selected=$('tradeNetwork').value,networks=selected==='all'?['base','bnb']:[selected],
  unavailable=networks.filter(c=>failedNetworks.includes(c)),pending=!!trade&&networks.some(c=>!trade.coverage[c].current),
  rows=(trade?.trades||[]).filter(t=>selected==='all'||t.chain===selected);
 const message=unavailable.length?(rows.length?'Could not check new UNI trades. Showing your confirmed trades.':'Reading unavailable')
  :rows.some(t=>!t.verified||!Number.isFinite(t.usd))?'Some trade costs are awaiting receipt verification.'
  :pending?'Checking newer trades. Confirmed trades are shown below.':'';
 const health=$('tradeHealth');
 health.replaceChildren();
 if(message){
  if(unavailable.length===1)health.append(chainName(unavailable[0])+' · ');
  const label=document.createElement('span');label.textContent=message;health.append(label);
 }
 health.classList.toggle('on',!!message);
 $('tradeCount').textContent=trade?rows.length+' recorded swaps':'Buy / sell history';
 $('tradeHistory').innerHTML=rows.length?'<table class="uni-trade-table"><thead><tr><th>Time</th><th>Side</th><th class="num">UNI</th><th class="num">Trade price</th><th class="num">Paid / received</th></tr></thead><tbody>'+rows.map(t=>
  '<tr><td>'+esc(when(t.ts))+' MYT<small>'+chainName(t.chain)+'</small></td><td data-label="'+esc(window.TFI18n?.translate('Side')||'Side')+'" class="'+(t.side==='buy'?'up':'down')+'">'+(t.side==='buy'?'Buy':'Sell')+'</td><td data-label="UNI" class="num">'+esc(num(t.uni))+'</td><td data-label="'+esc(window.TFI18n?.translate('Trade price')||'Trade price')+'" class="num">'+esc(unitPrice(t.price))+'</td><td data-label="'+esc(window.TFI18n?.translate('Paid / received')||'Paid / received')+'" class="num">'+esc(money(t.usd))+'</td></tr>'
 ).join('')+'</tbody></table>':'<div class="uni-trade-empty">'+(unavailable.length?'Reading unavailable':!trade?'Reading your UNI swap history…':pending?'No UNI trades recorded yet. Checking for new trades.':'No UNI buys or sells on this network.')+'</div>';
 $('historyCoverage').innerHTML=trade?networks.map(c=>'<span>'+chainName(c)+' · '+(trade.coverage[c].checkedAt?'<span>Last checked</span>: '+esc(when(trade.coverage[c].checkedAt))+' MYT':'<span>New trades have not been checked yet.</span>')+'</span>').join('<br>')+(!trade.historyComplete?'<br><span>Older activity is still being verified separately.</span>':''):'';
}
function render(){renderPrice();renderHistory();renderLP();renderTotals();}
function renderTotals(){
 const display=displayTrade(),view=lp||lastLP,
  overview=uniTradeOverview({trade:display,lpView:view});
 $('uniPrice').textContent=money(overview.averageBuyPriceUsd);
 $('uniHeld').textContent=num(overview.heldUni);
 $('uniHeldDetail').textContent='Wallet '+num(overview.walletUni)+' · LP '+num(overview.lpUni);
 let record=null;
 const sourceTimes=[...Object.values(strategy?.book?.chains||{}).map(s=>s.ts),...Object.values(display?.quotes||{}).map(q=>q.ts),Date.parse(view?.generated)/1000],freshSources=sourceTimes.length>=4&&sourceTimes.every(ts=>Number.isFinite(ts)&&ts>0&&Date.now()/1000-ts<=180&&ts<=Date.now()/1000+30);
 if(strategyReplay&&market?.complete&&view&&freshSources&&uniLPState(view).fresh&&!pendingCosts()
    &&!marketFailed&&!lpFailed&&!strategyFailed)try{
  record=valueUniStrategy(strategyReplay,{trade:display,lpView:view});
  lastStrategyTotals=record;lastStrategyAt=Math.min(...sourceTimes);
 }catch{/* Keep the previous complete calculation while independent readers catch up. */}
 totalsCurrent=!!record&&Number.isFinite(overview.heldUni);
 const retained=!record&&!!lastStrategyTotals;
 record||=lastStrategyTotals;
 const label=(name,n)=>'<span>'+name+'</span> <span>'+esc(money(n))+'</span>';
 $('uniCapital').textContent=money(record?.capitalUsd);
 $('uniCapitalDetail').innerHTML=record?label('Original',record.originalUsd)+' · '+label('Added',record.addedUsd)+(record.withdrawnUsd>.004?' · '+label('Withdrawn',record.withdrawnUsd):''):'Reading strategy cash history…';
 $('uniWorth').textContent=money(record?.valueNowUsd);
 $('uniWorthDetail').innerHTML=record?label('Wallet',record.walletValueUsd)+' · '+label('LP',record.lpValueUsd)+' · '+label('Cash',record.cashUsd)+(record.pendingValueUsd>.004?' · '+label('Pending',record.pendingValueUsd):''):'Includes returned LP cash';
 $('uniPnl').textContent=money(record?.pnlUsd);$('uniPnl').className='uni-trade-value '+(record?.pnlUsd>.004?'up':record?.pnlUsd<-.004?'down':'');
 $('uniPnlDetail').innerHTML=record?label('Realized',record.realizedUsd)+' · '+label('Current',record.unrealizedUsd):'Realized + current';
 const syncing=!!strategy&&!strategy.complete,hasError=strategyFailed||marketFailed||lpFailed||Object.keys(strategy?.errors||{}).length;
 const costWarning=pendingCosts()||Object.values(strategy?.errors||{}).some(s=>/trade cost|trade verification/.test(s));
 $('strategyHealth').textContent=retained?'Strategy figures could not refresh. Last verified reading: '+when(lastStrategyAt)+' MYT.':costWarning?'Waiting for verified trade costs before updating capital, value and P&L.':hasError?'Strategy cash history could not be verified yet. Retrying automatically.':syncing||!record?'Strategy cash history is syncing. Prices and LP cards refresh independently.':'';
 $('strategyHealth').classList.toggle('on',!!$('strategyHealth').textContent);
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
 if(!view){$('uniLps').innerHTML='<div class="card uni-trade-empty">'+(lpFailed?'Your current UNI LPs could not be verified.':'Reading your current UNI LPs…')+'</div>';return;}
 if(!Array.isArray(view.position_data)){$('uniLps').innerHTML='<div class="card uni-trade-empty">Your current UNI LPs could not be verified.</div>';return;}
 const canonical=view.position_data,ids=new Set(canonical.filter(p=>TOKENS[p.chain]&&[p.raw?.token0?.address?.toLowerCase(),p.raw?.token1?.address?.toLowerCase()].includes(TOKENS[p.chain])).map(p=>p.chain+':'+String(p.id).replace(/^#/,'')));
 const rows=(view.live||[]).filter(p=>ids.has(p.chain+':'+String(p.id).replace(/^#/,'')));
 $('uniLps').innerHTML=rows.length?LPCards.list(rows):'<div class="card uni-trade-empty">'+(uniLPState(view).partial?'Your current UNI LPs could not be verified.':'No current UNI LPs in the LP Book.')+'</div>';
 const status=uniLPState(view);
 $('lpHealth').textContent=lpFailed||status.partial||!status.fresh?'Could not refresh every LP reading. Previous figures keep their original reading time.':'';
 requestAnimationFrame(()=>LPCards.align($('uniLps')));
}
async function loadTrades(){
 if(tradeBusy||document.hidden)return;
 tradeBusy=true;
 try{
  const selected=$('tradeNetwork').value,networks=selected==='all'?Object.keys(TOKENS):[selected];
  await Promise.all(networks.map(async chain=>{
   try{const next=await json('/api/uni?view=history&chain='+chain,12000);
    if(next.scope?.length!==1||next.scope[0]!==chain)throw Error('Unexpected UNI network');
    trade=mergeUniTradeFeeds(trade,next);
    failedNetworks=failedNetworks.filter(key=>key!==chain);
    if(next.errors[chain])failedNetworks.push(chain);
   }catch{if(!failedNetworks.includes(chain))failedNetworks.push(chain);}
  }));
  // The service worker may return a previously complete reading while offline.
  for(const [chain,coverage] of Object.entries(trade.coverage)){
   const age=Date.now()/1000-coverage.checkedAt;
   if(coverage.current&&(age>180||age < -30)){
    coverage.current=false;trade.complete=false;failedNetworks.push(chain);
   }
  }
  try{localStorage.setItem(KEY,JSON.stringify(trade));}catch{}
 }catch{failedNetworks=Object.keys(TOKENS);}finally{tradeBusy=false;}
 renderHistory();renderTotals();
}
async function loadLP(){
 if(lpBusy||document.hidden)return;
 lpBusy=true;
 try{
  const next=await json('/api/lpbook?scope=uni',15000);
  if(!next?.cards||!Array.isArray(next.live))throw Error('LP reading unavailable');
  const state=uniLPState(next);
  if(lastLP&&Date.parse(next.generated)<Date.parse(lastLP.generated))throw Error('Older LP reading');
  lpFailed=state.partial||!state.fresh;
  if(lpFailed&&lastLP&&Date.now()-Date.parse(lastLP.generated)<300000)lp=lastLP;
  else{
   lp=next;
   if(state.fresh&&!state.partial)lastLP=next;
  }
 }catch{lpFailed=true;}finally{lpBusy=false;}
 renderLP();renderTotals();
}
async function loadStrategy(){
 if(strategyBusy||document.hidden)return;
 strategyBusy=true;
 try{
  const next=await json('/api/uni?view=strategy');
  if(next?.schemaVersion!=='uni-strategy-view-v1'||typeof next.complete!=='boolean')throw Error('Invalid strategy reading');
  validateUniStrategy(next.book);
  const replay=next.complete?replayUniStrategy(next.book):null;
  strategy=next;strategyReplay=replay;strategyFailed=false;
 }catch{strategyFailed=true;}finally{strategyBusy=false;}
 renderTotals();
}
async function loadMarket(){
 if(marketBusy||document.hidden)return;
 marketBusy=true;
 try{
  const next=await json('/api/uni?view=market',9000);
  if(!validMarket(next))throw Error('Invalid current reading');
  if(Object.entries(next.quotes).some(([k,q])=>q.ts<market?.quotes?.[k]?.ts))throw Error('Older UNI quote');
  market=next;marketFailed=false;
 }catch{marketFailed=true;}finally{marketBusy=false;}
 renderPrice();renderTotals();
}
async function loadSavedTrades(){
 try{
  const book=await json('/uni-trades.json',6000),saved=savedUniTradeFeed(book);
  trade=trade?mergeUniTradeFeeds(saved,trade):saved;
  savedQuotes=Object.fromEntries(Object.entries(book.quotes||{}).filter(([chain,q])=>validQuote(chain,q)));
  renderHistory();renderPrice();renderTotals();
 }catch{/* Live checks can recover independently from a missing snapshot. */}
}
try{
 const saved=JSON.parse(localStorage.getItem(KEY)||'null');
 if(validUniTradeFeed(saved)){
  trade={...saved,complete:false,coverage:Object.fromEntries(Object.entries(saved.coverage).map(([c,s])=>[c,{...s,current:false}]))};
 }
}catch{}
$('tradeNetwork').addEventListener('change',()=>{renderHistory();stamp();loadTrades();});window.addEventListener('tf-language-change',render);
$('uniPnlRecordBtn').addEventListener('click',()=>{renderPnlRecord(lastStrategyTotals,lastStrategyAt);$('uniPnlRecord').showModal();});
$('uniPnlRecordClose').addEventListener('click',()=>$('uniPnlRecord').close());
$('uniPnlRecord').addEventListener('click',event=>{if(event.target!==$('uniPnlRecord'))return;const rect=event.target.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)event.target.close();});
render();loadMarket();loadSavedTrades();loadTrades();loadLP();loadStrategy();setInterval(loadMarket,10000);setInterval(loadTrades,10000);setInterval(loadLP,10000);setInterval(loadStrategy,30000);setInterval(stamp,1000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden){loadMarket();loadTrades();loadLP();loadStrategy();}});
