/* Independent of the minute-by-minute personal holdings poll. */
import {validCompounds} from './vkat-core.mjs?v=237';
const $=id=>document.getElementById(id),KEY='tf_avkat_days_v1';
let reading=null,failed=false,busy=false,timer;
function render(){
  const zh=window.TFI18n?.getLanguage()==='zh-CN'||document.documentElement.lang==='zh-CN';
  const t=(en,cn)=>zh?cn:en,locale=zh?'zh-CN':'en-GB',tz='Asia/Kuala_Lumpur';
  const section=$('compoundHistory'),status=$('compoundStatus'),body=$('compoundRows');
  $('compoundTitle').textContent=t('Daily avKAT compounding','avKAT 每日复投');
  $('compoundDate').textContent=t('Date · MYT','日期 · 马来西亚时间');
  $('compoundAmount').textContent=t('KAT reinvested in the vault','金库复投的 KAT');
  const fresh=validCompounds(reading);
  section.dataset.state=failed||!fresh?(reading?'saved':failed?'unavailable':'loading'):'ready';
  if(!reading){
    status.textContent=failed?t('Retrying…','正在重试…'):t('Loading…','加载中…');
    return;
  }
  const today=new Date(Date.now()+28800000).toISOString().slice(0,10);
  const peak=Math.max(...reading.days.map(d=>d.kat));
  const source=reading.days.some(d=>d.mcp>0)?t('Katana MCP + vault events','Katana MCP 与金库记录'):t('Vault events','金库记录');
  const time=new Date(reading.at*1000).toLocaleString(locale,{timeZone:tz,day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  status.textContent=(failed||!fresh?t('Saved','已保存'):source)+' · '+time+' MYT';
  body.replaceChildren();
  for(const row of reading.days){
    const tr=document.createElement('tr'),label=document.createElement('th'),amount=document.createElement('td');
    label.scope='row';
    label.textContent=row.date===today?t('Today so far','今日截至目前'):
      new Date(row.date+'T00:00:00Z').toLocaleDateString(locale,{timeZone:tz,day:'numeric',month:'short'});
    amount.textContent=row.kat.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
    amount.style.setProperty('--share-ratio',String(row.kat/peak));
    tr.append(label,amount);body.append(tr);
  }
}
async function refresh(){
  if(busy||document.hidden)return;
  clearTimeout(timer);busy=true;
  try{
    const response=await fetch('/api/vkat?view=compounding',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(24000)});
    if(!response.ok||!/^application\/json\b/i.test(response.headers.get('content-type')||''))throw Error();
    const next=await response.json();
    if(!validCompounds(next)||reading&&next.at<reading.at)throw Error();
    reading=next;failed=false;
    try{localStorage.setItem(KEY,JSON.stringify(reading));}catch{}
  }catch{failed=true;}
  finally{busy=false;render();timer=setTimeout(refresh,failed?30000:300000);}
}
try{
  const saved=JSON.parse(localStorage.getItem(KEY));
  if(validCompounds(saved,Date.now(),86400)){reading=saved;failed=true;}
}catch{}
render();refresh();
document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();refresh();}});
window.addEventListener('online',refresh);
window.addEventListener('tf-language-change',render);
