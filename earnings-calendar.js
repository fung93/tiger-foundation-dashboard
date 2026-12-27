/* Load the recorded ledgers only when the calendar is opened. */
import {earningsDays,investmentReturn,mytDate} from './earnings-core.mjs';
import {t,esc,money,num,pct,line,stamp,signed,action,load,save,pick,option,field,title,note,zh} from './planner-kit.mjs';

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
  button.querySelector('span').textContent=label;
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
  const [book,morpho,history]=await Promise.all(['/lpbook.json','/morpho-history.json','/history.json'].map(read));
  if(!dialog.open||id!==generation)return;
  try{
    const days=earningsDays(book,morpho,history);
    if(!days.size)throw Error('No history');
    renderCalendar(body,{days,missing:!book||!morpho||!history});
  }catch{
    body.innerHTML=note(t('Could not read saved history.','无法读取历史。'))+action('retry',t('Try again','重试'));
    body.querySelector('button').onclick=openCalendar;
  }
}
button.onclick=openCalendar;
close.onclick=()=>dialog.close();
dialog.addEventListener('close',()=>{if(!dialog.open){generation++;body.replaceChildren();}});
dialog.addEventListener('click',e=>{
  if(e.target!==dialog)return;
  const b=dialog.getBoundingClientRect();
  if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)dialog.close();
});

function renderCalendar(root,{days,missing}){
  const keys=[...days.keys()].sort(),flows=load('flows');
  const today=mytDate(Date.now()/1000);
  let selected=keys.filter(k=>k<=today&&Number.isFinite(days.get(k).change)).at(-1)||keys.at(-1);
  let month=selected.slice(0,7),mode='change';
  root.innerHTML='<div class="pl-month">'+action('prev','‹')+'<strong></strong>'+action('next','›')+'</div>'+
    pick('series',t('Calendar measure · MYT','日历指标 · 马来西亚时间'),
      option('change',t('Change incl. funding','含资金流的变动'))+
      option('return',t('P&L excl. funding','扣除资金流的盈亏'))+
      option('paid',t('LP fees collected','已领取 LP 手续费'))+option('rewards',t('Rewards claimed','已领取奖励'))+
      option('realized',t('Realised LP P&L','已实现 LP 盈亏'))+option('open',t('Open LP P&L','未平仓 LP 盈亏'))+
      option('supplyUsd',t('Lending interest','出借利息'))+option('borrowUsd',t('Borrowing cost','借款利息')))+
    '<div class="pl-calendar"></div><div id="pl-day"></div>'+
    note(t('Each item uses its own reading time. Fees and rewards use claim prices. Interest uses unchanged Morpho shares, valued at each interval end. Gaps and earlier unrecorded supply shares show a dash.',
      '各项采用各自的读数时间。手续费和奖励按领取时价格计算。利息依据未变化的 Morpho 份额，按各时段结束价格计算。数据缺失或早期未记录的供应份额显示为横线。'))+
    (missing?note(t('Some data sources are unavailable.','部分数据源暂不可用。')):'');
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
      let value=mode==='return'?investmentReturn(d,flows)?.gain:d?.[mode];
      if(mode==='borrowUsd'&&Number.isFinite(value))value=-value;
      const compact=Number.isFinite(value)?value.toLocaleString('en-US',{notation:'compact',maximumSignificantDigits:3}):'—';
      html+='<button type="button" data-day="'+key+'" aria-label="'+key+' '+money(value)+'" aria-pressed="'+(key===selected)+'"'+
        (!d?' disabled':'')+'><span>'+i+'</span><b class="'+(value>0?'pl-up':value<0?'pl-down':'')+'">'+compact+'</b></button>';
    }
    grid.innerHTML=html;
  };
  const show=()=>{
    const el=root.querySelector('#pl-day'),d=days.get(selected);
    if(!d){el.innerHTML=note(t('No recorded days in this month.','本月暂无记录。'));return;}
    const gain=investmentReturn(d,flows);
    const tokens=Object.entries(d.accrued||{}).map(([k,n])=>num(n,8)+' '+esc(k.split('@')[0])).join(' + ');
    el.innerHTML=title(selected+' · MYT')+(d.mark?note(t('LP reading','LP 读数')+' · '+stamp(d.mark)):'')+
      line(t('LP fees accrued · sampled','LP 应计手续费 · 采样'),tokens||(d.accrued?'0':'—'))+
      line(t('LP fees collected','已领取 LP 手续费'),money(d.paid))+line(t('Rewards claimed','已领取奖励'),money(d.rewards))+
      line(t('Lending interest','出借利息'),money(d.supplyUsd))+line(t('Borrowing cost','借款利息'),money(d.borrowUsd))+
      line(t('Realised LP P&L at close','LP 平仓已实现盈亏'),signed(d.realized))+
      line(t('Open LP P&L at last reading','未平仓 LP 读数盈亏'),signed(d.open))+
      (d.flowKey?title(t('Portfolio including vault','含金库的资产组合'))+note(stamp(d.from)+' → '+stamp(d.to))+
      line(t('Change before funding adjustment','资金调整前的变动'),signed(d.change))+
      line(t('Investment P&L','投资盈亏'),gain?signed(gain.gain)+' · '+pct(gain.rate):'—')+
      note(t('Enter deposits minus withdrawals over this interval. Confirm 0 if none. Exclude internal transfers. Return uses opening value. The breakdown above is separate.',
        '填写此时段存入减去取出的金额。没有外部资金流请确认 0。排除内部转账。回报率按期初价值计算。上方明细单独展示。'))+
      '<div class="pl-fields">'+field('funding',t('External funding · USD','外部净流入 · USD'),flows[d.flowKey]??'',null)+action('confirm',t('Save locally','保存到本机'))+'</div><p class="pl-note" role="status"></p>':
      note(t('Two consecutive portfolio readings including the vault are required.','需要连续两天包含金库的资产读数。')));
    const confirm=el.querySelector('[data-action="confirm"]');
    if(confirm)confirm.onclick=()=>{
      const field=el.querySelector('input');
      if(!field.reportValidity())return;
      if(field.value==='')delete flows[d.flowKey];else flows[d.flowKey]=field.valueAsNumber;
      const stored=save('flows',flows);
      mode='return';root.querySelector('select').value=mode;
      drawGrid();show();
      el.querySelector('[role="status"]').textContent=stored?t('Saved locally. Clear and save to undo.','已保存。清空后保存可撤销。'):t('Storage unavailable.','无法保存。');
    };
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
