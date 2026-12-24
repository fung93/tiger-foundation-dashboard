import {fetchUniJSON} from './uni-refresh.mjs?v=190';
import {uniTradeOverview} from './uni-accounting.mjs?v=188';
import {replayUniStrategy,valueUniStrategy,validateUniStrategy} from './uni-strategy-core.mjs?v=189';
const $=id=>document.getElementById(id),TOKENS={base:'0xc3de830ea07524a0761646a6a4e4be0e114a3c83',bnb:'0xbf5140a22578168fd562dccf235e5d43a02ce9b1'};
let lp=null,lastLP=null,lpBusy=false,lpFailed=false,
 strategy=null,verifiedBook=null,strategyReplay=null,strategyBusy=false,strategyFailed=false,strategyRetry=null,lastStrategyTotals=null,lastStrategyAt=null,totalsCurrent=false,
 market=null,savedQuotes={},marketBusy=false,marketFailed=false;
const money=n=>{if(!Number.isFinite(n))return '—';const value=Math.abs(n)<.005?0:n;return (value<0?'-$':'$')+Math.abs(value).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});};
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
function stamp(){
 const dates=Object.values(market?.quotes??savedQuotes).map(q=>q.ts),ts=dates.length?Math.min(...dates):0,
  fresh=market?.complete&&!marketFailed&&dates.length===2&&ts>0&&Date.now()/1000-ts<=180&&dates.every(t=>t<=Date.now()/1000+30);
 const complete=fresh&&totalsCurrent&&!strategyFailed&&!lpFailed
  &&Date.now()/1000-lastStrategyAt<=180&&uniLPState(lp||lastLP).fresh;
 const box=$('stamp');box.className='stamp'+(complete?'':' stale');box.innerHTML='<span class="dot"></span><span class="st">'+(complete?'LIVE':fresh?'PARTIAL':ts?'STALE':'LOADING')+'</span><br>'+(ts?new Date(ts*1000).toLocaleTimeString('en-GB',{timeZone:'Asia/Kuala_Lumpur',hour12:false}):'—');
 box.title=ts?when(ts)+' MYT':'';
}
function renderPrice(){
 const quotes=market?.quotes??savedQuotes;
 $('uniCurrentPrice').textContent=money((quotes.base||quotes.bnb)?.priceUsd);
 stamp();
}
function render(){renderPrice();renderLP();renderTotals();}
function renderTotals(){
 const display=displayTrade(),view=lp||lastLP,
  overview=uniTradeOverview({trade:display,lpView:view});
 $('uniPrice').textContent=money(overview.averageBuyPriceUsd);
 $('uniHeld').textContent=num(overview.heldUni);
 $('uniHeldDetail').textContent='Wallet '+num(overview.walletUni)+' · LP '+num(overview.lpUni);
 let record=null;
 const now=Date.now()/1000,marketTimes=[...Object.values(display.quotes||{}).map(q=>q.ts),Date.parse(view?.generated)/1000];
 const fresh=ts=>Number.isFinite(ts)&&ts>0&&now-ts<=180&&ts<=now+30;
 const cashTimes=Object.values(verifiedBook?.chains||{}).map(s=>s.ts);
 const liveCash=!!strategy?.complete&&strategy.book===verifiedBook&&!strategyFailed&&cashTimes.every(fresh);
 // A saved cash ledger can support a dated initial reading only when today's
 // wallet quantities and every open LP still reconcile to that exact ledger.
 if(strategyReplay&&(liveCash||!lastStrategyTotals)&&market?.complete&&view
    &&marketTimes.length===3&&marketTimes.every(fresh)&&uniLPState(view).fresh&&!marketFailed&&!lpFailed)try{
  if(display.wallets.some(w=>BigInt(w.raw)>0n&&!verifiedBook.chains[w.chain]))throw Error('Missing strategy network');
  if(!liveCash)for(const w of strategyReplay.wallets.filter(w=>w.symbol==='UNI')){
   const current=display.wallets.find(x=>x.chain===w.chain&&x.owner===w.owner);
   if(!current||BigInt(current.raw)!==BigInt(w.quantity))throw Error('Wallet quantity changed');
  }
  record=valueUniStrategy(strategyReplay,{trade:display,lpView:view});
  lastStrategyTotals=record;lastStrategyAt=Math.min(...cashTimes,...marketTimes);
 }catch{/* Keep the previous complete calculation while independent readers catch up. */}
 totalsCurrent=liveCash&&!!record&&Number.isFinite(overview.heldUni);
 const retained=(!liveCash||!record)&&!!lastStrategyTotals;
 record||=lastStrategyTotals;
 const label=(name,n)=>'<span>'+name+'</span> <span>'+esc(money(n))+'</span>';
 const extra=(name,n)=>n>.004?' <span class="uni-extra">· '+label(name,n)+'</span>':'';
 $('uniCapital').textContent=money(record?.capitalUsd);
 $('uniCapitalDetail').innerHTML=record?label('Original',record.originalUsd)+' · '+label('Added',record.addedUsd)+extra('Withdrawn',record.withdrawnUsd):'Reading strategy cash history…';
 $('uniWorth').textContent=money(record?.valueNowUsd);
 $('uniWorthDetail').innerHTML=record?label('Wallet',record.walletValueUsd)+' · '+label('LP',record.lpValueUsd)+' · '+label('Cash',record.cashUsd)+extra('Pending',record.pendingValueUsd):'Includes returned LP cash';
 $('uniPnl').textContent=money(record?.pnlUsd);$('uniPnl').className='uni-trade-value '+(record?.pnlUsd>.004?'up':record?.pnlUsd<-.004?'down':'');
 $('uniPnlDetail').innerHTML=record?label('Realized',record.realizedUsd)+' · '+label('Current',record.unrealizedUsd):'Realized + current';
 const hasError=!verifiedBook&&(strategyFailed||Object.keys(strategy?.errors||{}).length);
 const incomplete=marketFailed||lpFailed||verifiedBook&&market&&view&&!record;
 $('strategyHealth').textContent=retained?'Last verified reading · '+when(lastStrategyAt)+' MYT'
  :hasError?'Strategy cash history could not be verified yet. Retrying automatically.'
  :incomplete?'Some live readings could not be refreshed.'
  :strategy&&!strategy.complete?'Strategy cash history is syncing. Prices and LP cards refresh independently.':'';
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
 if(strategyBusy||document.hidden)return;
 clearTimeout(strategyRetry);
 strategyBusy=true;
 let resume=false;
 try{
  const next=await json('/api/uni?view=strategy');
  if(next?.schemaVersion!=='uni-strategy-view-v1'||typeof next.complete!=='boolean')throw Error('Invalid strategy reading');
  validateUniStrategy(next.book);
  if(next.complete&&Object.keys(next.errors||{}).length)throw Error('Incomplete strategy reading');
  if(next.complete)acceptCashBook(next.book);
  // A provider can fail after a verified prefix. Resume that progress even
  // with a transport error. A stalled reader returns to the normal interval.
  const progress=Object.entries(next.book.chains).some(([k,s])=>s.cursor<s.head&&s.cursor>(strategy?.book.chains[k]?.cursor??s.startBlock-1));
  const temporary=Object.values(next.errors||{}).some(e=>/HTTP (403|429|5\d\d)|timed? ?out|reading (budget|limit)|rate.?limit/i.test(e));
  resume=!next.complete&&(progress||retries===3&&temporary);
  strategy=next;strategyFailed=false;
 }catch{strategyFailed=true;resume=retries===3;}finally{strategyBusy=false;}
 if(resume&&retries>0)strategyRetry=setTimeout(()=>loadStrategy(retries-1),4000);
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
  renderPrice();
 }catch{/* Live quotes are independent of the last saved pool reading. */}
}
window.addEventListener('tf-language-change',render);
$('uniPnlRecordBtn').addEventListener('click',()=>{renderPnlRecord(lastStrategyTotals,lastStrategyAt);$('uniPnlRecord').showModal();});
$('uniPnlRecordClose').addEventListener('click',()=>$('uniPnlRecord').close());
$('uniPnlRecord').addEventListener('click',event=>{if(event.target!==$('uniPnlRecord'))return;const rect=event.target.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)event.target.close();});
render();loadMarket();loadSavedQuotes();loadLP();loadStrategy();loadSavedStrategy();setInterval(loadMarket,10000);setInterval(loadLP,10000);setInterval(loadStrategy,30000);setInterval(stamp,1000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden){loadMarket();loadLP();loadStrategy();}});
