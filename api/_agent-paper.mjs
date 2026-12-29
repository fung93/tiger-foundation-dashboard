/* Each published idea retains its original holdings and pool. Measurements
   are prospective. Missed deadlines never become zero profit or a win. */
import {principalEdge} from './_agent-opportunities.mjs';
import {autoHash} from './_agent-auto-state.mjs';

const DAY=86400000,WINDOW=6*3600000;
export const HORIZONS=[1,7,14,30];
export function openPaper(row,quote,{id,policyVersion,ai,choice=0}){
  const options=[row.options[choice],...row.options.filter((_,i)=>i!==choice)];
  return {id,key:row.key,pair:row.pair,policyVersion,reviewer:ai?.status==='reviewed'?'openai':'local',at:quote.observed,last:quote.observed,
    tokens:autoHash([quote.tokens,quote.baseIndex]),end:row.end||null,step:0,covered:0,
    bands:options.map(o=>({low:o.low,high:o.high,liquidity:o.liquidity,units:o.units,width:o.width,
      daily:o.daily,inside:0,earned:0,active:true}))};
}
export function updatePapers(prior,quotes,now,version){
  const state=structuredClone(prior||{active:[],results:{},recent:[],lessons:{}}),completed=[];
  for(const item of state.active){
    const quote=quotes[item.key],matching=quote&&autoHash([quote.tokens,quote.baseIndex])===item.tokens;
    const valid=matching&&quote.observed>item.last&&quote.observed<=now+30000&&now-quote.observed<90000;
    if(valid){
      const dt=quote.observed-item.last;
      // A sampled interval earns only when both endpoints were inside.
      if(dt<=WINDOW)item.covered+=dt;
      for(const b of item.bands){
        const inside=quote.tick>=b.low&&quote.tick<b.high;
        if(dt<=WINDOW&&b.active&&inside){
          b.inside+=dt;
          const until=Math.min(quote.observed,item.end??Infinity);
          b.earned+=Math.max(0,until-item.last)/DAY*b.daily;
        }
        b.active=inside;
      }
      item.last=quote.observed;
    }
    while(item.step<HORIZONS.length){
      const days=HORIZONS[item.step],due=item.at+days*DAY;
      const observed=valid&&quote.observed>=due&&quote.observed-due<=WINDOW;
      if(!observed&&now<due+WINDOW)break;
      const result={id:item.id,key:item.key,pair:item.pair,days,opened:item.at,policyVersion:item.policyVersion,reviewer:item.reviewer,
        at:observed?quote.observed:null,missed:!observed,alternatives:[]};
      const series=item.reviewer==='openai'?(state.reviewed??={}):state.results;
      const totals=series[days]??={count:0,missed:0,modeled:0,edgeSum:0,scenarioSum:0};
      if(observed){
        const coverage=item.covered/(quote.observed-item.at);
        result.coverage=coverage;
        for(const b of item.bands){
          const principal=principalEdge(b,quote);
          result.alternatives.push({width:b.width,principal,inside:item.covered?b.inside/item.covered:null,
            scenario:coverage>=.8?principal+b.earned:null});
        }
        const main=result.alternatives[0];
        totals.count++;totals.edgeSum+=main.principal;
        if(main.scenario!==null){totals.modeled++;totals.scenarioSum+=main.scenario;}
        // At most one lesson per pool per MYT opening date. A repeated
        // manual review cannot multiply the weight of an identical market.
        if(days===7&&version===item.policyVersion&&coverage>=.8){
          const lesson=state.lessons[item.key]??={samples:0,insideSum:0,last:-1};
          const day=Math.floor((item.at+28800000)/DAY);
          if(day>lesson.last){
            lesson.last=day;lesson.samples++;lesson.insideSum+=main.inside;
          }
        }
      }else totals.missed++;
      completed.push(result);item.step++;
    }
  }
  state.active=state.active.filter(item=>item.step<HORIZONS.length);
  state.recent=[...completed.reverse(),...state.recent].slice(0,12);
  return {state,completed};
}
export function learnedOrder(rows,lessons){
  for(const row of rows){
    const lesson=lessons[row.key];
    // After repeated poor containment, widen the paper comparison by one
    // level, never narrow a band just because a recent APR was high.
    if(!lesson||lesson.samples<3||lesson.insideSum/lesson.samples>=.8)continue;
    const wider=row.options.filter(o=>o.width>row.options[0].width).sort((a,b)=>a.width-b.width)[0];
    if(wider){
      row.options=[wider,...row.options.filter(o=>o!==wider)];
      row.widened=true;
    }
  }
  return rows.sort((a,b)=>b.options[0].score-a.options[0].score);
}
