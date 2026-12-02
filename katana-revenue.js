/* Independent network income table. Arithmetic and coverage come from deterministic code. */
import {buildRevenueView} from './katana-revenue-core.mjs?v=197';
const $=id=>document.getElementById(id),KEY='tf_katana_revenue_v2',POLL=300000,MAX_AGE=15*60,PERIODS=[1,7,21,30],
 esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
 fmt=n=>Number.isFinite(n)?n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—',
 money=n=>Number.isFinite(n)?(n<0?'−$':'$')+fmt(Math.abs(n)):'—',
 when=ts=>new Date(ts*1000).toLocaleString('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
let view=null,busy=false,failed=false,failure='';
const usable=v=>v?.schemaVersion==='katana-revenue-v1'&&Array.isArray(v.sources)&&v.sources.length===4
 &&PERIODS.every(d=>v.totals?.[d]&&v.sources.every(s=>s.periods?.[d]));
const amount=p=>money(p?.usd??p?.knownUsd);
function valueCell(p,days){return `<td data-label="${days}D"><b>${amount(p)}</b>${p.coveredDays>0&&p.coveredDays<days?`<small>${p.coveredDays}/${days} <span>days recorded</span></small>`:''}</td>`;}
function render(){
 if(!view){$('revenueHealth').textContent=failure;return;}
 $('revenuePeriod').innerHTML='<span>USD totals over completed reporting days.</span> <span>Through</span> '+esc(when(view.reporting.end))+' MYT.';
 $('revenueRows').innerHTML=view.sources.map(s=>{
  const known=PERIODS.some(d=>s.periods[d].knownUsd!==null),status=!known?'No verified data':s.state?.completeRevenue===true?'':'Partial coverage';
  return `<tr><th scope="row" title="${esc(s.detail)}"><span>${esc(s.name)}</span>${status?`<small>${status}</small>`:''}</th>`
   +PERIODS.map(d=>valueCell(s.periods[d],d)).join('')+'</tr>';
 }).join('');
 $('revenueTotals').innerHTML='<tr><th scope="row">'+(view.totals[30].complete?'Network total':'Recorded subtotal')+'</th>'
  +PERIODS.map(d=>`<td data-label="${d}D"><b>${amount(view.totals[d])}</b>${view.totals[d].complete?'':'<small>Partial coverage</small>'}</td>`).join('')+'</tr>';
 $('revenueEvidence').innerHTML=view.sources.map(s=>`<p><b>${esc(s.name)}:</b> ${esc(s.detail)} ${esc(s.state?.note||'Awaiting a verified revenue feed.')}${s.scope?' '+esc(s.scope):''}${s.lastReportedDay?' <span>Last reporting day</span>: '+esc(s.lastReportedDay)+' UTC.':''}${s.evidenceUrl?` <a href="${esc(s.evidenceUrl)}" target="_blank" rel="noopener noreferrer">Source ↗</a>`:''}</p>`).join('');
 $('revenueHealth').textContent=failure||(view.status==='complete'?'':'Partial figures cover recorded days only.');
 stamp();
}
function stamp(){if(!view)return;const old=Date.now()-Date.parse(view.generatedAt)>MAX_AGE*1000,b=$('revenueStatus');
 b.textContent=failed||old?'STALE':view.status==='complete'?'Reported':view.status==='partial'?'Partial data':'Needs sources';b.classList.toggle('stale',failed||old);}
async function load(force=false){if(busy||!force&&document.hidden)return;busy=true;
 try{const r=await fetch('/api/vkat?view=revenue',{cache:'no-store',signal:AbortSignal.timeout(35000)}),v=await r.json();
  if(!r.ok||!usable(v))throw Error('The revenue reading is unavailable');view=v;failed=false;failure='';try{localStorage.setItem(KEY,JSON.stringify(v));}catch{}
 }catch{failed=true;failure=view?'Could not refresh revenue. Previously recorded figures and their reporting dates are retained.':'Revenue sources could not be read yet. Network totals continue to refresh independently.';}
 finally{busy=false;render();}}
async function savedReading(){try{const r=await fetch('/katana-revenue.json',{cache:'no-store',signal:AbortSignal.timeout(6000)});
 if(r.ok&&!view){const saved=buildRevenueView(await r.json());if(!view){view=saved;failed=true;render();}}}catch{/* The live pass reports its own availability. */}}
try{const seed=JSON.parse(localStorage.getItem(KEY)||'null');if(usable(seed)){view=seed;failed=true;}}catch{}
render();savedReading();load(true);setInterval(()=>load(),POLL);setInterval(stamp,1000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)load(true);});
