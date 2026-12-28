/* Independent of the minute-by-minute personal holdings poll. */
import {validCompounds,compoundTotals} from './vkat-core.mjs?v=238';
const $=id=>document.getElementById(id),KEY='tf_avkat_days_v2';
const amount=n=>n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const dollars=n=>Number.isFinite(n)?'$'+amount(n):'—';
let reading=null,failed=false,busy=false,timer;
function render(){
  const zh=window.TFI18n?.getLanguage()==='zh-CN'||document.documentElement.lang==='zh-CN';
  const t=(en,cn)=>zh?cn:en,locale=zh?'zh-CN':'en-GB',tz='Asia/Kuala_Lumpur';
  const section=$('compoundHistory'),status=$('compoundStatus'),body=$('compoundRows');
  $('compoundTitle').textContent=t('Daily avKAT compounding','avKAT 每日复投');
  $('compoundDate').textContent=t('Date · MYT','日期 · MYT');
  $('compoundAmount').textContent=t('Vault total (KAT)','金库合计 (KAT)');
  $('compoundUsd').textContent=t('Value (USD)','价值 (USD)');
  $('compoundTotalLabel').textContent=t('7-day total','7 天合计');
  const fresh=validCompounds(reading)&&!reading.saved;
  section.dataset.state=failed||!fresh?(reading?'saved':failed?'unavailable':'loading'):'ready';
  if(!reading){
    status.textContent=failed?t('Retrying…','正在重试…'):t('Loading…','加载中…');
    return;
  }
  const today=new Date(Date.now()+28800000).toISOString().slice(0,10);
  const peak=Math.max(...reading.days.map(d=>d.kat));
  const source=reading.days.some(d=>d.mcp>0)?t('Katana MCP + vault events','Katana MCP 与金库记录'):t('Vault events','金库记录');
  const time=new Date(reading.at*1000).toLocaleString(locale,{timeZone:tz,day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const valuation=t('USD at daily close, latest price today','每日收盘价，今日按最新价');
  status.textContent=(failed||!fresh?t('Saved','已保存'):source)+' · '+time+' MYT · '+valuation;
  body.replaceChildren();
  for(const row of reading.days){
    const tr=document.createElement('tr'),label=document.createElement('th'),kat=document.createElement('td'),usd=document.createElement('td');
    label.scope='row';
    label.textContent=row.date===today?t('Today so far','今日截至目前'):
      new Date(row.date+'T00:00:00Z').toLocaleDateString(locale,{timeZone:tz,day:'numeric',month:'short'});
    kat.textContent=amount(row.kat);
    kat.style.setProperty('--share-ratio',String(row.kat/peak));
    usd.textContent=dollars(row.usd);
    tr.append(label,kat,usd);body.append(tr);
  }
  const total=compoundTotals(reading.days);
  $('compoundTotalKat').textContent=amount(total.kat);
  $('compoundTotalUsd').textContent=dollars(total.usd);
  $('compoundTotal').hidden=false;
}
async function refresh(){
  if(busy||document.hidden)return;
  clearTimeout(timer);busy=true;
  try{
    const response=await fetch('/api/vkat?view=compounding',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(24000)});
    if(!response.ok||!/^application\/json\b/i.test(response.headers.get('content-type')||''))throw Error();
    const next=await response.json();
    if(!validCompounds(next,Date.now(),next.saved===true?86400:900)||reading&&next.at<reading.at)throw Error();
    reading=next;failed=next.saved===true;
    try{localStorage.setItem(KEY,JSON.stringify(reading));}catch{}
  }catch{failed=true;}
  finally{busy=false;render();timer=setTimeout(refresh,failed?30000:reading.days.some(d=>!Number.isFinite(d.usd))?60000:240000);}
}
try{
  const saved=JSON.parse(localStorage.getItem(KEY));
  if(validCompounds(saved,Date.now(),86400)){reading=saved;failed=true;}
}catch{}
render();refresh();
document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();refresh();}});
window.addEventListener('online',refresh);
window.addEventListener('tf-language-change',render);
