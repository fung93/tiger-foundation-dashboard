import {inventory} from './planner-math.mjs?v=256';
import {PERIODS} from './uni-forecast.mjs?v=236';
import {t,num,note,signed,periods} from './planner-kit.mjs';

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
