/* Live Katana network totals and personal avKAT at the same pinned block. */
import {validVkatHoldings,freshVkatHoldings} from './vkat-core.mjs?v=240';
const $=id=>document.getElementById(id),MYT='Asia/Kuala_Lumpur';
const fmt=(n,dp=2)=>Number.isFinite(n)?n.toLocaleString('en-US',{minimumFractionDigits:dp,maximumFractionDigits:dp}):'—';
const big=n=>!Number.isFinite(n)?'—':n>=1e9?fmt(n/1e9)+'B':n>=1e6?fmt(n/1e6)+'M':fmt(n,0);
const share=n=>Number.isFinite(n)?fmt(n*100,1)+'%':'—',when=ts=>new Date(ts*1000).toLocaleString(window.TFI18n?.getLanguage()==='zh-CN'?'zh-CN':'en-GB',{timeZone:MYT,day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const KEY='tf_vkat_holdings_v1',POLL=60000,RETRIES=[2500,10000];
let view=null,lastOk=false,busy=false,failed=false,retryTimer,attempt=0;
function metric(cells,i,value,sub,unit=''){const box=cells[i].querySelector('.overview-value');box.textContent=value;
 if(unit){const span=document.createElement('span');span.className='unit';span.textContent=' '+unit;box.append(span);}cells[i].querySelector('.metric-sub').textContent=sub;}
function render(){
 $('avkatUsdLabel').textContent=window.TFI18n?.getLanguage()==='zh-CN'?'总价值':'Total value';
 if(view){const n=view.network,c=$('network').children;
  metric(c,0,big(n.locked),'$'+big(n.locked*view.kat_usd)+' · '+share(n.locked/n.kat_supply)+' of all KAT · '+fmt(n.locks,0)+' locks','KAT');
  metric(c,1,big(n.avkat_supply),'Backed by '+big(n.avkat_kat)+' KAT · '+share(n.avkat_kat/n.locked)+' of network vKAT','avKAT');
  const change=n.avkat_rate_7d>0?(n.avkat_rate/n.avkat_rate_7d-1)*100:null;
  metric(c,2,fmt(n.avkat_rate,4),'KAT per avKAT'+(change===null?'':' · '+(change>=0?'+':'')+fmt(change)+'% in 7 days'));
  const h=view.holdings.avkat;
  // Wallet and collateral are the same shares valued at the same block.
  const value=h.amount*n.avkat_rate*view.kat_usd;
  $('avkatUsd').textContent=Number.isFinite(value)?'$'+fmt(value):'—';
  metric($('personalAvkat').children,0,fmt(h.amount),'Wallet '+fmt(h.wallet_amount)+' · Lending collateral '+fmt(h.collateral_amount),'avKAT');
 }
 const health=$('vkatHealth');
 health.textContent=!failed?'':view?'Last verified reading · '+when(view.head_ts)+' MYT':'Could not read Katana network data yet.';
 health.classList.toggle('on',failed);
 stamp();
}
function stamp(){
 const fresh=lastOk&&freshVkatHoldings(view),readAt=view?.head_ts,box=$('vkatStamp');
 box.className='stamp'+(fresh?'':' stale');
 box.dataset.state=fresh?'live':readAt?'stale':failed?'unavailable':'loading';
 box.title=readAt?when(readAt)+' MYT':'';
 box.replaceChildren();const dot=document.createElement('span');dot.className='dot';box.append(dot,document.createTextNode(fresh?'LIVE':readAt?'STALE':failed?'UNAVAILABLE':'LOADING'),document.createElement('br'),document.createTextNode(readAt?new Date(readAt*1000).toLocaleTimeString('en-GB',{timeZone:MYT,hour12:false}):'—'));}
async function load(){
 if(busy||document.hidden)return;
 clearTimeout(retryTimer);
 busy=true;
 try{
  const url='/api/vkat?view=holdings'+(attempt?'&t='+Date.now():'');
  const r=await fetch(url,{cache:'no-store',redirect:'error',headers:{accept:'application/json'},signal:AbortSignal.timeout(23000)});
  // A gateway or sign-in document can have HTTP 200. Never display its
  // text or replace verified figures with an unverified response.
  if(!r.ok||r.redirected||!/^application\/json(\s*;|$)/i.test(r.headers.get('content-type')||''))throw Error();
  const next=await r.json();
  if(!freshVkatHoldings(next)||view&&(next.head<view.head||next.head_ts<view.head_ts))throw Error();
  view=next;lastOk=true;failed=false;attempt=0;
  try{localStorage.setItem(KEY,JSON.stringify({t:view.head_ts,v:view}));}catch{}
 }catch{
  lastOk=false;failed=true;
  if(attempt<RETRIES.length)retryTimer=setTimeout(load,RETRIES[attempt++]);
 }finally{busy=false;render();}
}
function resume(){
 if(document.hidden||busy)return;
 attempt=0;load();
}
try{
 const seed=JSON.parse(localStorage.getItem(KEY)||'null');
 if(validVkatHoldings(seed?.v))view=seed.v;
}catch{}
render();load();
setInterval(resume,POLL);setInterval(stamp,1000);
document.addEventListener('visibilitychange',resume);
window.addEventListener('online',resume);
window.addEventListener('tf-language-change',render);
