/* Load the recorded ledgers only when the calendar is opened. */
import {earningsDays,mytDate} from './earnings-core.mjs?v=237';
import {t,money,line,stamp,signed,action,option,title,note,zh} from './planner-kit.mjs';

const mount=document.querySelector('[data-earnings-calendar]');
const icon='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v16H4z M4 10h16 M8 3v4 M16 3v4 M8 14h2 M14 14h2 M8 17h2"/></svg>';
mount.innerHTML=action('calendar',icon+'<span></span>');
const button=mount.querySelector('button'),dialog=document.createElement('dialog');
button.setAttribute('aria-haspopup','dialog');
dialog.className='pl-dialog';
dialog.setAttribute('data-i18n-skip','');
dialog.setAttribute('aria-labelledby','pl-heading');
dialog.innerHTML='<div class="pl-head"><h2 id="pl-heading"></h2><button type="button" data-close>×</button></div><div class="pl-body"></div>';
const body=dialog.querySelector('.pl-body'),close=dialog.querySelector('[data-close]');
document.body.append(dialog);
function translateButton(){
  const label=t('Earnings calendar','收益日历');
  button.setAttribute('aria-label',label);
  button.title=label;
  button.querySelector('span').textContent=mount.closest('#earnCard')?'':label;
  dialog.querySelector('h2').textContent=label;
  close.setAttribute('aria-label',t('Close','关闭'));
}
translateButton();
window.addEventListener('tf-language-change',translateButton);

let generation=0;
async function read(path){
  try{
    const response=await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(12000)});
    return response.ok?await response.json():null;
  }catch{return null;}
}
async function openCalendar(){
  const id=++generation;
  body.innerHTML=note(t('Reading saved history…','正在读取历史…'));
  if(!dialog.open)dialog.showModal();
  dialog.scrollTop=0;
  const [book,claims,history]=await Promise.all(['/lpbook.json','/claims.json','/history.json'].map(read));
  if(!dialog.open||id!==generation)return;
  try{
    const days=earningsDays(book,claims,history);
    if(!days.size)throw Error('No history');
    renderCalendar(body,{days,missing:!book||!claims||!history});
  }catch{
    body.innerHTML=note(t('Could not read saved history.','无法读取历史。'))+action('retry',t('Try again','重试'));
    body.querySelector('button').onclick=openCalendar;
  }
}
button.onclick=event=>{event.stopPropagation();openCalendar();};
close.onclick=()=>dialog.close();
dialog.addEventListener('close',()=>{if(!dialog.open){generation++;body.replaceChildren();}});
dialog.addEventListener('click',e=>{
  if(e.target!==dialog)return;
  const b=dialog.getBoundingClientRect();
  if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)dialog.close();
});

function renderCalendar(root,{days,missing}){
  const keys=[...days.keys()].sort(),today=mytDate(Date.now()/1000);
  const labels={change:t('Total value change','总价值变动'),wallet:t('Wallet value','钱包价值'),
    defi:t('DeFi position value','DeFi 仓位价值'),paid:t('LP fees collected','已领取 LP 手续费')};
  let selected=keys.filter(k=>k<=today&&days.get(k).ts).at(-1)||keys.at(-1);
  let month=selected.slice(0,7),mode='change';
  root.innerHTML='<div class="pl-month">'+action('prev','‹')+'<strong></strong>'+action('next','›')+'</div>'+
    '<div class="pl-field"><select name="series" aria-label="'+t('Calendar measure','日历指标')+'">'+
    Object.entries(labels).map(([key,label])=>option(key,label)).join('')+'</select></div>'+
    '<div class="pl-calendar"></div><div id="pl-day" aria-live="polite"></div>'+
    (missing?note(t('Some readings are unavailable.','部分读数暂时无法获取。')):'');
  const prev=root.querySelector('[data-action="prev"]'),next=root.querySelector('[data-action="next"]');
  prev.setAttribute('aria-label',t('Previous month','上个月'));next.setAttribute('aria-label',t('Next month','下个月'));
  const grid=root.querySelector('.pl-calendar');
  const drawGrid=()=>{
    const date=new Date(month+'-01T00:00:00Z'),count=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
    root.querySelector('.pl-month strong').textContent=date.toLocaleDateString(zh()?'zh-CN':'en-GB',{timeZone:'UTC',year:'numeric',month:'long'});
    prev.disabled=month<=keys[0].slice(0,7);next.disabled=month>=today.slice(0,7);
    let html=t('Mon Tue Wed Thu Fri Sat Sun','一 二 三 四 五 六 日').split(' ').map(x=>'<span>'+x+'</span>').join('');
    html+='<i></i>'.repeat((date.getUTCDay()+6)%7);
    for(let i=1;i<=count;i++){
      const key=month+'-'+String(i).padStart(2,'0'),d=days.get(key);
      const value=d?.[mode],showSign=mode==='change';
      const compact=Number.isFinite(value)?value.toLocaleString('en-US',{notation:'compact',
        maximumSignificantDigits:3,signDisplay:showSign?'exceptZero':'auto'}):'—';
      html+='<button type="button" data-day="'+key+'" aria-label="'+key+' '+money(value)+'" aria-pressed="'+(key===selected)+'"'+
        (!d?' disabled':'')+'><span>'+i+'</span><b class="'+(showSign&&value>0?'pl-up':showSign&&value<0?'pl-down':'')+'">'+compact+'</b></button>';
    }
    grid.innerHTML=html;
  };
  const show=()=>{
    const el=root.querySelector('#pl-day'),d=days.get(selected);
    if(!d){el.innerHTML=note(t('No recorded days in this month.','本月暂无记录。'));return;}
    el.innerHTML=title(d.ts?stamp(d.ts):selected+' · MYT')+
      line(labels.change,signed(d.change))+line(labels.wallet,money(d.wallet))+
      line(labels.defi,money(d.defi))+line(labels.paid,money(d.paid));
  };
  const navigate=by=>{
    const d=new Date(month+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+by);
    month=d.toISOString().slice(0,7);selected=keys.filter(k=>k.startsWith(month)).at(-1);
    drawGrid();show();
  };
  prev.onclick=()=>navigate(-1);next.onclick=()=>navigate(1);
  grid.onclick=e=>{
    const b=e.target.closest('[data-day]');if(!b)return;
    selected=b.dataset.day;drawGrid();show();
    grid.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
  };
  root.querySelector('select').onchange=e=>{mode=e.target.value;drawGrid();};
  drawGrid();show();
}
