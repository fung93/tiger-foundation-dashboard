import {inventory,compareRanges,candidatePositions} from './planner-math.mjs';
import {PERIODS} from './uni-forecast.mjs?v=236';
import {t,num,esc,pct,note,field,input,signed,money,stamp,periods,langText,option} from './planner-kit.mjs';
import {fetchUniJSON} from './uni-refresh.mjs?v=190';

export function periodButtons(){
  return '<div class="pl-periods" data-i18n-skip role="group" aria-label="'+t('Forecast period','估算时长')+'">'+
    PERIODS.map(h=>'<button type="button" aria-pressed="'+(h===24)+'" data-hours="'+h+'">'+periods(h)+'</button>').join('')+'</div>';
}

export function scenarioNote(p,r){
  const f=r.forecast;
  if(!f?.expected)return '';
  const low=inventory(p,r.range.tickLower,r.range.tickUpper,r.liquidity,f.lowerPrice);
  return '<div class="pl-scenario-note" data-i18n-skip>'+t('Lower price scenario','较低价格情境')+' · $'+num(f.lowerPrice,6)+' / UNI · '+
    t('Principal P&L','本金盈亏')+' '+signed(low?low.usd-r.capitalUsd:null)+
    note(t('20th percentile of replayed prices, excluding fees. Losses can be larger. Sampled paths can miss moves between readings.',
      '按历史价格重演的第 20 百分位数计算，不含手续费。实际亏损可能更大，采样间的波动可能被遗漏。'))+'</div>';
}

let live=null,checking=false,checkedAt=0;
async function checkPosition(draw){
  if(checking||document.hidden||Date.now()-checkedAt<60000)return;
  checking=true;checkedAt=Date.now();
  try{
    const v=await fetchUniJSON('/api/lpbook?scope=uni',{timeoutMs:14000});
    if(!v?.uni?.complete||!Array.isArray(v.position_data)||!Array.isArray(v.uni.positions)||Number(v.health?.behind?.base)>0||
       v.uni.positions.some(p=>p.status==='open'&&!v.position_data.some(row=>row.status==='observed'&&
         row.chain===p.chain&&String(row.id)===String(p.id)&&row.owner===p.owner))||
       Object.keys(v.health?.errors||{}).some(s=>s.startsWith('base')))throw Error('Incomplete LP');
    live=v;
  }catch{live=null;}finally{checking=false;draw();}
}
function activePositions(book,p){
  const at=Date.parse(live?.generated)/1000;
  const current=p.chain==='base'&&Date.now()/1000-at>=-30&&Date.now()/1000-at<90;
  const saved=candidatePositions(book,p);
  if(!current)return {rows:saved,at:book?.runs?.at(-1)?.ts,current:false};
  const rows=[];
  for(const row of live.position_data){
    const raw=row.raw;
    if(row.status!=='observed'||row.pool!==p.pool||row.chain!==p.chain||raw?.token0?.address!==p.token0.address||
      !live.uni.positions.some(r=>r.status==='open'&&r.key===p.chain+':'+row.id&&r.owner===row.owner)||
      raw.token0.decimals!==p.token0.decimals||raw.token1?.decimals!==p.token1.decimals||
      raw?.token1?.address!==p.token1.address||!(Number(raw.liquidity)>0)||!Number.isInteger(raw.lowerTick)||
      !Number.isInteger(raw.upperTick)||raw.lowerTick>=raw.upperTick)continue;
    const old=saved.find(r=>String(r.id)===String(row.id)&&r.wallet===row.owner&&r.liq===raw.liquidity&&r.deposits?.length===1);
    rows.push({key:p.chain+':'+row.id,id:row.id,pool:row.pool,chain:row.chain,lo:raw.lowerTick,hi:raw.upperTick,
      liq:raw.liquidity,opened_ts:old?.opened_ts});
  }
  return {rows,at,current:true};
}
export function setupComparison(card,s,draw){
  const panel=card.querySelector('.pl-compare');
  panel.innerHTML='<summary>'+langText('Compare with my current LP','与当前 LP 比较')+'</summary>'+
    '<div class="pl-fields"><label class="pl-field">'+langText('Position','仓位')+'<select name="position"></select></label>'+
    field('gas',langText('Gas · USD','网络费 · USD'))+field('swap',langText('Swap + slippage · USD','兑换费及滑点 · USD'))+
    '</div><div class="pl-results" aria-live="polite"></div>';
  panel.addEventListener('toggle',draw);
  panel.addEventListener('input',draw);
  card.querySelectorAll('[data-hours]').forEach(btn=>btn.addEventListener('click',()=>{
    s.hours=Number(btn.dataset.hours);
    for(const b of card.querySelectorAll('[data-hours]'))b.setAttribute('aria-pressed',String(btn===b));
    draw(true);
  }));
}
export function drawComparison(card,s,p,r,{book,history,market,now,current,draw}){
  const panel=card.querySelector('.pl-compare');
  if(!panel?.open||card.hidden||!s.open)return;
  if(p.chain==='base')checkPosition(draw);
  const select=panel.querySelector('select'),result=panel.querySelector('.pl-results');
  const source=activePositions(book,p),positions=source.rows;
  panel.querySelector('.pl-fields').hidden=!positions.length;
  const key=positions.map(x=>x.key).join('|');
  if(key!==select.dataset.key){
    const previous=select.value;
    select.innerHTML=positions.map(x=>option(x.key,'#'+x.id)).join('');
    if(positions.some(x=>x.key===previous))select.value=previous;
    select.dataset.key=key;
  }
  const position=positions.find(x=>x.key===select.value);
  const fail=msg=>{result.innerHTML=note(msg);};
  if(!position)return fail(!book&&!source.current?t('Waiting for LP Book.','正在等待 LP 账本。'):
    t('No open position in this pool at the last reading.','上次读数中，此池没有持仓。'));
  const gas=input(panel,'gas'),swap=input(panel,'swap');
  const c=compareRanges(p,position,r.range,{now,hours:s.hours??24,history,market,gas,swap});
  if(!c)return fail(t('A complete pool and price history is needed.','需要完整的流动池和价格记录。'));
  const line=(label,a,b)=>'<div><span>'+label+'</span><b>'+a+'</b><b>'+b+'</b></div>';
  const period=periods(s.hours??24),pending=c.costs===null;
  const label=source.current&&current?t('Verified position','已验证仓位'):t('Recorded scenario','历史读数情境');
  result.innerHTML=note(label+' · '+stamp(source.at)+' · '+t('Existing range','当前区间')+' $'+num(c.prices[0],6)+' – $'+num(c.prices[1],6))+
    note(t('Both ranges use the current principal','两种区间均使用当前本金')+' '+money(c.capital)+' · '+
      t('Approximate swap size','预计兑换金额')+' '+money(c.turnover))+
    '<div class="pl-matrix">'+line(period,t('Keep','保留'),t('Move','调仓'))+
    line(t('Time in range','区间内时间'),pct(c.keep.occupancy),pct(c.moved.occupancy))+
    line(t('Expected fees','预估手续费'),money(c.keep.fees),money(c.moved.fees))+
    line(t('Move costs','调仓成本'),'$0.00',money(c.costs))+
    line(t('Fees after costs','扣费后收入'),money(c.keep.fees),pending?'—':signed(c.moved.fees-c.costs))+
    line(t('Lower price P&L','低价情境盈亏'),signed(c.keep.low),signed(c.moved.low))+'</div>'+
    (pending?note(t('Enter both costs, including zero if confirmed. They are never assumed free.','请填写两项成本。若已确认免费，请输入 0。')):
    '<div class="pl-callout">'+t('Extra fees after costs','扣除成本后增加的手续费')+' '+signed(c.delta)+' · '+
    t('Payback','回本时间')+' '+(c.payback===null?t('No fee advantage','无额外手续费收益'):num(c.payback,2)+'h'+
      (c.payback>(s.hours??24)?' · '+t('Beyond this period','超过所选时段'):''))+'</div>')+
    note(t('Payback assumes a steady fee advantage. Price changes can outweigh it. The lower price scenario excludes fees and costs.',
      '回本时间假设手续费优势不变。价格变化可能抵消收益。低价情境不含手续费和成本。'));
}
