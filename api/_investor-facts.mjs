// Private, bounded evidence for a single question. No wallet addresses, raw
// receipts, source prose, model-selected URLs or instructions enter this view.
import {readAgentJSON,calculateAgentLending} from './_agent-context.mjs';
import {autoFresh,autoHash} from './_agent-auto-state.mjs';
import {rangeRequest,compareRange} from './_investor-range.mjs';
import {screen,riskReview} from './_agent-opportunities.mjs';
import {positionMarket,trackedIdentity} from './_agent-auto-analysis.mjs';
import {replayClosed} from './_agent-lp-replay.mjs';
import {earningsDays,mytDate} from '../earnings-core.mjs';
import {uniTradeOverview} from '../uni-accounting.mjs';
import {validateUniStrategy,replayUniStrategy,valueUniStrategy} from '../uni-strategy-core.mjs';
import {uniEstimate} from '../uni-core.mjs';
import {estimateFees,estimateReward} from '../strategy-core.mjs';
import {buildUniFeeHistory} from '../uni-fee-model.mjs';
import {freshVkatHoldings,validCompounds,avkatIncrement,compoundTotals} from '../vkat-core.mjs';
import {requestedPortfolioStress,stressPortfolio} from '../agent-portfolio-stress.mjs';

const finite=Number.isFinite;
const fmt=(n,d=2)=>finite(n)?n.toFixed(d):'—';
const usd=n=>finite(n)?(n<0?'−$':'$')+fmt(Math.abs(n)):'—';
const label=s=>typeof s==='string'&&/^[\w +/.,$#-]{1,36}$/.test(s)&&!/0x[a-f\d]{12}/i.test(s)?s:'—';
const stamp=ms=>new Date(ms+28800000).toISOString().slice(0,16).replace('T',' ')+' MYT';
const pick=(s,keys)=>Object.fromEntries(keys.filter(k=>finite(s[k])).map(k=>[k,s[k]]));

export function uniFacts(cash,market,lp,now){
  if(cash?.schemaVersion!=='uni-strategy-view-v1'||market?.schemaVersion!=='uni-market-view-v1'||
     !cash.complete||!market.complete||[cash,market].some(v=>Object.keys(v.errors||{}).length)||
     !lp?.uni?.complete||lp.health?.behind?.base>0||Object.keys(lp.health?.errors||{}).some(k=>/^base\b/i.test(k)))return null;
  const {book}=cash;
  validateUniStrategy(book);
  const times=[Date.parse(lp.generated)/1000,...['base','bnb'].map(k=>market.quotes[k]?.ts),
    ...Object.values(book.chains).map(c=>c.ts)];
  if(!times.every(ts=>finite(ts)&&ts<=now/1000+30&&ts>=now/1000-180)||!Object.keys(book.chains).length)return null;
  const replay=replayUniStrategy(book);
  if(!replay.available||market.wallets.some(w=>w.uni>0&&!book.chains[w.chain]||w.ts!==market.quotes[w.chain]?.ts||w.block!==market.quotes[w.chain]?.block||
    !/^\d+$/.test(w.raw)||Number(BigInt(w.raw))/1e18!==w.uni||!(market.quotes[w.chain].priceUsd>0)))return null;
  const trade={wallets:market.wallets,quotes:market.quotes,book:{wallets:book.wallets},
    trades:book.events.filter(e=>e.trade).map(e=>({id:e.id,chain:e.chain,side:e.trade.side,verified:e.trade.verified,
      usd:e.trade.usd,uni:Number(BigInt(e.trade.raw))/1e18}))};
  const overview=uniTradeOverview({trade,lpView:lp});
  if(!finite(overview.heldUni))return null;
  const result=valueUniStrategy(replay,{trade,lpView:lp});
  if(![result.capitalUsd,result.valueNowUsd,result.pnlUsd].every(finite))return null;
  return {at:Math.min(...times)*1000,...pick(overview,['heldUni','averageBuyPriceUsd','walletUni','lpUni']),
    ...pick(result,['originalUsd','addedUsd','withdrawnUsd','capitalUsd','valueNowUsd','walletValueUsd','cashUsd',
      'lpValueUsd','pendingValueUsd','pnlUsd','realizedUsd','unrealizedUsd'])};
}

// Compare each LP with its own earlier reading. Only measured, comparable
// open positions contribute. Reset the baseline if liquidity changes.
export function positionSignals(context,previous,now){
  const baseline={},alerts=[];
  if(context.lp?.status!=='fresh'||!autoFresh(context.lp.ts,now))return {baseline,alerts};
  for(const row of context.lp.positions||[]){
    const p=row.canonical;
    if(!p||p.status!=='observed'||!autoFresh(p.observedAt,now))continue;
    const name=label(p.chain)+' · '+label(row.pair)+' #'+label(String(p.id));
    const market=positionMarket(p,null,now);
    if(p.inRange===false)alerts.push({kind:'outside',name});
    else if(p.inRange===true&&market){
      const distance=Math.min(market.tick-p.raw.lowerTick,p.raw.upperTick-market.tick);
      if(distance>=0&&distance<=100)alerts.push({kind:'near',name});
    }
    const apr=row.apr_detail,identity=trackedIdentity(p);
    if(!identity||!p.raw?.liquidity||!apr?.available||!apr.complete||!finite(apr.pct))continue;
    const key=autoHash([identity,p.raw.liquidity,p.raw.lowerTick,p.raw.upperTick]),old=previous?.[key];
    const age=now-old?.at;
    baseline[key]=age>=0&&age<86400000?old:{at:now,pct:apr.pct};
    if(age>=3600000&&age<=90000000&&old.pct>0&&apr.pct<=old.pct*.8)
      alerts.push({kind:'decline',name,before:old.pct,after:apr.pct,at:old.at});
  }
  return {baseline,alerts};
}

// The model chooses data sources. Calculations use the dashboard's own records.
export const sections=['portfolio','lp','loans','risk','uni','guide','kat','calendar','learning'];
const translate=zh=>(en,cn)=>zh?cn:en;
function makeCollector(zh){
  const facts=[],t=translate(zh);
  function add(source,at,detail,rank=1){
    if(!detail||!finite(at)||at<=0)return;
    facts.push({source,at:stamp(at),detail,rank});
  }
  const missing=source=>facts.push({source,detail:t('No verified reading available.','暂无已验证读数。'),rank:3});
  function finish(){
    // Keep complete lines and dates. No truncation through a price or unit.
    let bytes=0;
    return facts.sort((a,b)=>b.rank-a.rank).filter(row=>{
      const size=new TextEncoder().encode(JSON.stringify(row)).length;
      if(bytes+size>12000)return false;
      bytes+=size;return true;
    }).slice(0,38).map(({rank,...row})=>row);
  }
  return {add,missing,finish,t};
}

function portfolioFacts(c,now,want,{add,missing,t}){
  const s=c.snapshot,source=t('Portfolio','资产组合'),priority=want.portfolio?4:1;
  const rows=[...(s?.assets||[]),...(s?.liabilities||[])].filter(r=>!r.representationOf&&r.kind!=='exposure');
  const current=rows.filter(r=>r.status==='fresh'&&autoFresh(r.observedAt,now)&&finite(r.valueUsd));
  if(current.length&&s.status==='complete'&&current.length===rows.length&&finite(s.navUsd))
    add(source,Math.min(...current.map(r=>Date.parse(r.observedAt))),t('Net value ','净值 ')+usd(s.navUsd),priority);
  else if(c.portfolio?.ts&&finite(c.portfolio.total_usd))
    add(source,Date.parse(c.portfolio.ts),t('Saved main balance ','主账户历史余额 ')+usd(c.portfolio.total_usd)+
      t(' · full live total unavailable',' · 实时总额不可用'),priority);
  else missing(source);
  if(c.portfolio?.vault_complete&&finite(c.portfolio.vault_usd)){
    const vaultAt=Date.parse(c.portfolio.vault_ts),mainAt=Date.parse(c.portfolio.ts);
    const matched=finite(c.portfolio.total_usd)&&Math.abs(vaultAt-mainAt)<=300000;
    add(source,vaultAt,t('Saved Tiger Vault ','历史金库 ')+usd(c.portfolio.vault_usd)+
      (matched?t(' · main + Vault ',' · 主账户与金库合计 ')+usd(c.portfolio.total_usd+c.portfolio.vault_usd):''),priority);
  }
  if(want.portfolio||want.risk){
    for(const r of current.sort((a,b)=>b.valueUsd-a.valueUsd).slice(0,10))
      add(source,Date.parse(r.observedAt),[label(r.chain),label(r.kind),label(r.symbol),usd(r.valueUsd)].join(' · '),1);
    for(const r of rows.filter(r=>r.status==='stale'&&['wallet','locked','other_defi'].includes(r.kind)&&
        r.valueUsd>0&&r.observedAt).sort((a,b)=>b.valueUsd-a.valueUsd).slice(0,16)){
      add(source,Date.parse(r.observedAt),[t('Saved','历史'),label(r.scope),label(r.chain),label(r.kind),
        label(r.symbol||r.protocol),finite(r.amount)?fmt(r.amount,6):'',usd(r.valueUsd)].filter(Boolean).join(' · '),1);
    }
    for(const row of c.portfolio?.chains||[])if(finite(row.total_usd))
      add(source,Date.parse(c.portfolio.ts),t('Saved · ','历史 · ')+label(row.name||row.key)+' '+usd(row.total_usd),1);
  }
}

function loanFacts(c,risk,now,question,want,{add,missing,t}){
  const target=Number(question.match(/(?:health(?: factor)?|hf|健康度)(?:\s+(?:target|to|of|at|above))?\s*[=:为到]?\s*(\d+(?:\.\d+)?)/i)?.[1]);
  if(risk.gaps.includes('Morpho'))missing('Morpho');
  else if(!risk.loans.length&&!risk.gaps.length)add('Morpho',Date.parse(c.lending.ts),t('No outstanding debt.','没有未偿还债务。'),want.loans?4:1);
  for(const loan of risk.loans){
    const row=c.lending.markets.find(r=>r.key===loan.market),ts=Date.parse(row.ts);
    add('Morpho',ts,label(loan.market)+t(' · debt ',' · 债务 ')+usd(row.debt_usd)+
      (want.loans?' ('+fmt(row.debt_amount,5)+' '+label(row.loan_token)+')'+t(' · collateral ',' · 抵押品 ')+usd(row.collateral_usd):'')+
      t(' · health ',' · 健康度 ')+fmt(loan.health,3)+
      t(' · collateral −15% vs debt → ',' · 抵押品相对债务下跌 15% → ')+fmt(loan.stressed,3)+
      ' · LTV '+fmt(loan.ltvPct)+'% / '+fmt(loan.lltvPct)+'%',want.loans||want.risk?4:1);
    if(target>=1&&target<=1000000&&!risk.gaps.includes('Morpho')){
      const x=calculateAgentLending(c,{market:row.key,targetHealth:target},{now});
      if(x.available&&finite(x.repay_amount)&&finite(x.borrow_amount))add('Morpho',ts,label(row.key)+
        t(' · target health ',' · 目标健康度 ')+target+t(' · repay ',' · 还款 ')+fmt(x.repay_amount,8)+' '+label(row.loan_token)+
        t(' · extra borrowing capacity ',' · 可额外借入 ')+fmt(x.borrow_amount,8)+' '+label(row.loan_token)+
        t(' at this reading only. Recheck before acting.','，仅为该时点估算，请先重新核实。'),6);
    }
  }
  const normalized=question.replace(/(BTC|ETH|KAT|USDG|USDC|USDT|SOL)\s*(下跌|跌|上涨|涨)/ig,(_,coin,move)=>coin+(/跌/.test(move)?' down ':' up '));
  const scenarios=requestedPortfolioStress(normalized);
  if(!Array.isArray(scenarios)||scenarios[0].id!=='requested')return;
  const markets=risk.loans.map(l=>({status:'ready',marketKey:l.market}));
  const cases=stressPortfolio({context:c,risk:{data:{markets}},scenarios,now}).cases;
  for(const r of cases){
    const scope=r.complete?t('Portfolio','组合'):t('Verified subset only','仅已核实的部分');
    const description=Object.entries(r.shocks).map(([k,v])=>k+' '+v+'%').join(' ')+(r.oracleRatioPct?' avKAT/KAT '+r.oracleRatioPct+'%':'');
    if(!r.rows.length&&!r.loans.length){missing(t('Stress test','压力测试'));continue;}
    add(t('Stress test','压力测试'),now,description+' · '+scope+
      (r.rows.length?t(' · fixed balances, change ',' · 固定余额，变动 ')+usd(r.verifiedChangeUsd):'')+
      r.loans.map(l=>' · '+label(l.key)+t(' health ',' 健康度 ')+fmt(l.health,3)).join(''),6);
  }
}

function lpFacts(c,risk,now,want,question,{add,missing,t}){
  const source=t('LP Book','LP 账本'),cards=c.lp?.cards;
  if(!cards||risk.gaps.includes('LP Book')||risk.gaps.includes('LP position'))missing(source);
  else{
    add(source,Date.parse(c.lp.ts),cards.open+t(' open · principal ',' 个持仓 · 本金 ')+usd(cards.value_usd)+
      t(' · net ',' · 净损益 ')+usd(cards.net_usd)+t(' · unclaimed ',' · 待领取 ')+usd(cards.unclaimed_usd)+
      t(' · outside range ',' · 区间外 ')+risk.outside+(finite(risk.concentration)?t(' · largest pool ',' · 最大资金池 ')+fmt(risk.concentration)+'%':''),want.lp?4:2);
    for(const row of c.lp.positions||[]){
      const p=row.canonical;
      if(!p||p.status!=='observed'||!autoFresh(p.observedAt,now))continue;
      add(source,Date.parse(p.observedAt),label(row.pair)+' #'+label(String(p.id))+' · '+label(p.chain)+' · '+usd(p.principalUsd)+
        ' · '+label(row.lower)+' – '+label(row.upper)+' · '+t('price ','价格 ')+label(row.price)+
        (row.metrics?t(' · cost ',' · 成本 ')+usd(row.metrics.costUsd)+t(' · net ',' · 净损益 ')+usd(row.metrics.netUsd)+
          t(' · claimed ',' · 已领取 ')+usd(row.metrics.claimedUsd)+t(' · unclaimed ',' · 待领取 ')+usd(row.metrics.unclaimedUsd):'')+
        (row.comparison?.available&&row.comparison.complete?t(' · vs holding ',' · 相对持币 ')+usd(row.comparison.difference_usd):'')+
        (row.apr_detail?.available&&row.apr_detail.complete?' · APR '+fmt(row.apr_detail.pct)+'%':'')+
        (p.inRange===false?t(' · out of range',' · 区间外'):''),question.includes(String(p.id))?6:want.lp?3:1);
    }
  }
  if(want.lp&&/fees?|claims?|手续费|领取/i.test(question))for(const claim of c.tracking?.claims?.slice(0,8)||[]){
    if(!finite(claim.amount)||!finite(claim.ts)||claim.ts>now/1000)continue;
    add(source,claim.ts*1000,label(claim.chain)+' · '+label(claim.pair)+' #'+label(String(claim.position_id))+
      t(' · claimed ',' · 已领取 ')+fmt(claim.amount,6)+' '+label(claim.token),3);
  }
  const rows=c.tracking?.closed||[],h=replayClosed(rows,now);
  if(!h.count){if(want.lp)missing(t('Closed LPs','已平仓 LP'));return;}
  const verified=rows.filter(r=>replayClosed([r],now).count);
  const clock=Math.max(...verified.map(r=>Date.parse(r.closed)));
  add(source,clock,h.count+t(' verified closes · income ',' 个已核实平仓 · 收入 ')+usd(h.incomeUsd)+
    t(' · net ',' · 净损益 ')+usd(h.bookNetUsd)+t(' · vs holding ',' · 相对持币 ')+usd(h.edgeUsd)+
    t(' · beat holding ',' · 优于持币 ')+h.beatHold+'/'+h.count+
    (h.excluded||c.tracking.closedOmitted?t(' · partial history',' · 部分历史'):'')+
    t(' · excludes unverified costs',' · 未计未核实成本'),want.lp?5:2);
  if(!want.lp&&!want.guide&&!want.uni)return;
  const order=[...verified].sort((a,b)=>b.net_usd-a.net_usd);
  const groups=new Map();
  for(const r of verified){
    const key=label(r.chain)+' '+label(r.pair);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(r);
    if(question.includes(String(r.id))||question.includes(mytDate(Date.parse(r.closed)/1000))||
      r===order[0]&&/best|most profitable|最大盈利|最好/i.test(question)||
      r===order.at(-1)&&/worst|loss|lost|亏损|最差/i.test(question))
      add(source,Date.parse(r.closed),key+' #'+label(String(r.id))+t(' closed · cost ',' 已平仓 · 成本 ')+usd(r.cost_usd)+
        t(' · income ',' · 收入 ')+usd(r.fee_usd)+t(' · net ',' · 净损益 ')+usd(r.net_usd)+t(' · vs holding ',' · 相对持币 ')+usd(r.comparison.difference_usd),6);
  }
  for(const [name,group] of groups){
    const stats=replayClosed(group,now);
    add(source,Math.max(...group.map(r=>Date.parse(r.closed))),name+' · '+stats.count+t(' closed · net ',' 个平仓 · 净损益 ')+usd(stats.bookNetUsd)+
      t(' · income ',' · 收入 ')+usd(stats.incomeUsd)+t(' · vs holding ',' · 相对持币 ')+usd(stats.edgeUsd),2);
  }
}

function calendarFacts(context,book,claims,question,now,{add,missing,t}){
  const source=t('Earnings calendar','收益日历'),days=earningsDays(book,claims,context);
  const date=question.match(/\b\d{4}-\d\d-\d\d\b/)?.[0]||
    (/yesterday|昨天/i.test(question)?mytDate(now/1000-86400):/today|今天/i.test(question)?mytDate(now/1000):null);
  let entries=date?[date]:[...days.keys()].sort().reverse().slice(0,8);
  const period=question.match(/(this|last) (week|month)|(?:last|past) (\d{1,3}) days|本月|上月/i);
  if(!date&&period){
    const today=mytDate(now/1000);
    const end=new Date(today+'T00:00:00Z'),start=new Date(end);
    const previous=/last|上月/i.test(period[0]);
    if(period[3]){
      const count=Number(period[3]);
      if(count<1||count>366)return missing(source);
      start.setUTCDate(start.getUTCDate()-count+1);
    }else if(/week/i.test(period[0])){
      start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7-(previous?7:0));
      if(previous)end.setTime(+start+6*86400000);
    }else{
      start.setUTCDate(1);
      if(previous){end.setTime(+start-86400000);start.setUTCMonth(start.getUTCMonth()-1);}
    }
    const dates=[];
    for(let day=+start;day<=+end;day+=86400000)dates.push(new Date(day).toISOString().slice(0,10));
    const rows=dates.map(d=>days.get(d)),asOf=Math.max(...rows.map(r=>r?.ts||0),book?.runs?.at(-1)?.ts||0);
    const total=key=>rows.every(r=>finite(r?.[key]))?usd(rows.reduce((sum,r)=>sum+r[key],0)):'—';
    if(!asOf||!rows.some(Boolean)||asOf>now/1000+30)return missing(source);
    add(source,asOf*1000,dates[0]+' – '+dates.at(-1)+t(' · balance change ',' · 余额变化 ')+total('change')+
      t(' · wallet ',' · 钱包 ')+total('wallet')+' · DeFi '+total('defi')+
      t(' · fees collected separately ',' · 另列已领取手续费 ')+total('paid')+
      t(' · missing days prevent totals. Today is partial.',' · 缺失日期无法汇总，今日仍在更新。'),6);
    entries=dates.reverse().filter(key=>days.has(key)).slice(0,8);
  }
  if(!entries.length||date&&!days.has(date))return missing(source);
  for(const key of entries){
    const d=days.get(key),at=d.ts||book?.runs?.at(-1)?.ts;
    if(!finite(at)||at>now/1000+30)continue;
    add(source,at*1000,key+t(' · balance change ',' · 余额变化 ')+usd(d.change)+
      t(' · wallet ',' · 钱包 ')+usd(d.wallet)+t(' · DeFi ',' · DeFi ')+usd(d.defi)+
      t(' · fees collected separately ',' · 另列已领取手续费 ')+usd(d.paid)+
      t(' (do not add again)','（不可重复计入）'),date?6:4);
  }
}

function katanaFacts(h,v,now,{add,missing,t}){
  if(freshVkatHoldings(h,now)){
    const a=h.holdings.avkat,r=h.network.avkat_rate;
    add('vKAT',h.head_ts*1000,fmt(a.amount,4)+' avKAT · '+usd(a.amount*r*h.kat_usd)+
      t(' · wallet ',' · 钱包 ')+fmt(a.wallet_amount,4)+t(' · collateral ',' · 抵押品 ')+fmt(a.collateral_amount,4)+
      ' · '+fmt(r,6)+' KAT/avKAT · '+fmt(h.kat_usd,6)+' USD/KAT',5);
  }else missing('vKAT');
  if(!validCompounds(v,now,v?.saved===true?86400:900))return missing(t('avKAT compounding','avKAT 复利'));
  const weekly=compoundTotals(v.days),ratio=avkatIncrement(v.rates,0,7);
  add('avKAT',v.at*1000,t('7 days including today · vault compounded ','含今日共 7 天 · 全金库复投 ')+
    fmt(weekly.kat)+' KAT · '+usd(weekly.usd)+(ratio?t(' · ratio change ',' · 比率变化 ')+fmt(ratio.percent,3)+'%':'')+
    (v.saved?t(' · saved',' · 历史'):''),4);
  v.days.forEach((d,i)=>{
    const delta=avkatIncrement(v.rates,i);
    add('avKAT',v.at*1000,d.date+(v.saved?t(' · saved',' · 历史'):'')+
      t(' · vault compounded ',' · 全金库复投 ')+fmt(d.kat)+' KAT · '+usd(d.usd)+
      (delta?t(' · KAT/avKAT change ',' · KAT/avKAT 变化 ')+fmt(delta.amount,6)+' ('+fmt(delta.percent,3)+'%)':''),4);
  });
}

function guideFacts(context,uni,book,market,policy,settings,now,question,{add,missing,t},studies){
  const calibration={history:book?buildUniFeeHistory(book):null,market};
  const view=screen({context,uni,policy,settings,now,calibration});
  const source=t('LP Guide / Strategy','LP 指南 / 策略');
  const named=question.match(/\b(?:base|bnb|katana)\b/i)?.[0]?.toLowerCase();
  // Filter explicit token pairs before calculating any deposit. General
  // cross-chain comparisons can include both LP Guide and Katana Strategy.
  const pairs=[...question.matchAll(/\b([a-z][\w.]{1,20})\s*[\/／]\s*([a-z][\w.]{1,20})\b/gi)]
    .map(m=>m.slice(1,3).map(s=>s.toLowerCase()))
    .filter(symbols=>symbols.some(s=>/^(?:vb)?(?:uni|usdc|usdt|usdbc|dai|eth|weth|btc|wbtc|kat|avkat)$/i.test(s)));
  const shortlist=pairs.length?view.shortlist.filter(r=>(!named||r.chain===named)&&
    pairs.some(symbols=>r.pair.toLowerCase().split(' / ').every(symbol=>symbols.includes(symbol)))):view.shortlist;
  if(!shortlist.length)return missing(source);
  // Reprice the requested deposit with the same liquidity and dilution math
  // as LP Guide. Never scale the headline APR to a different deposit.
  const normalized=question.replace(/(\d),(?=\d{3}\b)/g,'$1');
  const bounds=normalized.match(/(?:range|from|between|区间|范围)\s*(?:of|is|为|:|：)?\s*\$?(\d+(?:\.\d+)?)\s*(?:-|–|to|and|至|到)\s*\$?(\d+(?:\.\d+)?)/i);
  const capital=normalized.replace(bounds?.[0]||'','').match(/(?:\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:USD\b|美元))/i);
  const amount=capital?Number(capital[1]||capital[2]):1000;
  if(bounds||capital){
    let found=false;
    for(const r of shortlist){
      if(named&&r.chain!==named)continue;
      const pools=r.chain==='katana'?[...(context.strategy?.pools||[]),...(context.strategy?.fee_pools||[])]:
        uni.flatMap(v=>v?.pools||[]);
      const p=pools.find(p=>p.status==='fresh'&&(p.chain||'katana')===r.chain&&r.key===r.chain+':'+p.pool?.toLowerCase()&&
        (p.kind||'fees')===r.kind&&(r.chain==='katana'||p.at*1000===r.observed));
      if(!p||!(amount>0&&amount<=1e9))continue;
      const input={capitalUsd:amount,lowerPrice:bounds?Number(bounds[1]):r.options[0].lower,
        upperPrice:bounds?Number(bounds[2]):r.options[0].upper};
      if(!(input.lowerPrice>0&&input.upperPrice>input.lowerPrice))continue;
      const seconds=Math.floor(now/1000);
      const calc=r.chain!=='katana'?uniEstimate(p,{...input,amount,mode:'balanced'},{now:seconds,...calibration}):
        r.kind==='rewards'?estimateReward(p,input,{now:seconds,katUsd:context.strategy.kat_usd,rewardStart:p.campaign.start,rewardEnd:p.campaign.end}):
        estimateFees(p,input,{now:seconds,rewardEnd:seconds+604800});
      const daily=r.chain==='katana'?calc.usdPerDay:calc.feesPerDay;
      if(calc.error||!finite(daily)||!finite(calc.apr))continue;
      found=true;
      add(source,r.observed,label(r.chain)+' · '+label(r.pair)+' · '+fmt(r.fee/10000,3)+'%'+t(' · simulated ',' · 模拟 ')+
        usd(amount)+' · '+fmt(calc.range.lowerPrice,6)+' – '+fmt(calc.range.upperPrice,6)+
        (calc.inRange?t(' in range',' 区间内'):t(' outside range',' 区间外'))+
        (r.kind==='rewards'?t(' · rewards/day ',' · 每日奖励 '):t(' · fees/day ',' · 每日手续费 '))+
        usd(daily)+' · APR '+fmt(calc.apr*100)+'%'+t(' before costs at current conditions','（当前条件下，未扣成本）'),6);
    }
    if(!found)missing(t('Requested LP scenario','指定 LP 情景'));
    return;
  }
  for(const r of shortlist){
    const option=r.options[0];
    // Only quoted standard ranges are eligible for automatic paper tracking.
    // Keys and token identities stay server-side, separate from model evidence.
    const code=studies&&view.risk.gate==='clear'?'P'+studies.length:'';
    if(code)studies.push({code,row:r,quote:view.quotes[r.key],policyVersion:policy.version});
    add(r.chain==='katana'?t('Katana Strategy','Katana 策略'):t('LP Guide','LP 指南'),r.observed,
      (code?'['+code+'] ':'')+label(r.chain)+' · '+label(r.pair)+' · '+fmt(r.fee/10000,3)+'% · '+fmt(r.price,6)+
      t(' · paper $1,000 range ',' · 模拟 $1,000 区间 ')+fmt(option.lower,6)+' – '+fmt(option.upper,6)+
      (r.kind==='rewards'?t(' · rewards/day ',' · 每日奖励 '):t(' · fees/day ',' · 每日手续费 '))+usd(option.daily)+
      t(' in range · worst ±15% principal vs holding ','（区间内）· ±15% 情景最差本金与持币差额 ')+usd(option.downside)+
      (r.end?t(' · ends ',' · 截止 ')+stamp(r.end):''),named===r.chain?5:3);
  }
  if(named&&!view.sources.includes(named))missing(source+' · '+named);
}

export async function questionFacts({question,requested,zh,loadContext,origin,fetcher,clock,policy,settings,latest,studies}){
  const collector=makeCollector(zh),{add,missing,t}=collector;
  const want=Object.fromEntries(sections.map(name=>[name,requested.includes(name)]));
  // The host is fixed by the private Worker. Batch optional reads after core
  // reads to stay within the Workers connection limit. Never forward cookies.
  const target=rangeRequest(question);
  const paths=new Set();
  if(target){
    // Scope historical requests to the relevant chains. A separate current
    // quote can price the band while a history provider is catching up.
    for(const chain of ['base','bnb'])if(!target.chain||target.chain===chain)paths.add('/api/uni?chain='+chain);
    ['/api/uni?view=live','/lpbook.json','/uni-pool-history.json'].forEach(path=>paths.add(path));
  }
  if(want.uni)['/api/uni?view=market','/api/uni?view=strategy','/api/lpbook?scope=uni'].forEach(x=>paths.add(x));
  if(want.kat)['/api/vkat?view=holdings','/api/vkat?view=compounding'].forEach(x=>paths.add(x));
  if(want.guide&&!target)['/api/uni?chain=base','/api/uni?chain=bnb','/lpbook.json','/uni-pool-history.json'].forEach(x=>paths.add(x));
  if(want.calendar)['/claims.json','/lpbook.json'].forEach(x=>paths.add(x));
  let context;
  try{
    context=await loadContext({origin,fetcher,now:clock,timeoutMs:8500,tracking:true,conversation:true,
      needs:want.guide&&!target?['strategy']:[]});
  }catch{context={};}
  const data={},queue=[...paths];
  while(queue.length)await Promise.all(queue.splice(0,6).map(async path=>{
    data[path]=await readAgentJSON(origin+path,{fetcher,timeoutMs:target?10500:6500,maxBytes:2000000,init:{redirect:'manual'}}).catch(()=>null);
  }));
  const now=clock(),risk=riskReview(context,policy,settings,now);
  const safe=(name,fn)=>{try{fn();}catch{missing(name);}};
  if(want.portfolio||want.risk)safe('Portfolio',()=>portfolioFacts(context,now,want,collector));
  if(want.loans||want.risk||want.guide)safe('Morpho',()=>loanFacts(context,risk,now,question,want,collector));
  if(want.lp||want.guide||want.risk||want.learning)safe('LP Book',()=>lpFacts(context,risk,now,want,question,collector));
  if(want.calendar)safe('Calendar',()=>calendarFacts(context,data['/lpbook.json'],data['/claims.json'],question,now,collector));
  if(want.kat)safe('vKAT',()=>katanaFacts(data['/api/vkat?view=holdings'],data['/api/vkat?view=compounding'],now,collector));
  if(want.uni)safe('UNI Hub',()=>{
    const u=uniFacts(data['/api/uni?view=strategy'],data['/api/uni?view=market'],data['/api/lpbook?scope=uni'],now);
    if(!u)return missing('UNI Hub');
    add('UNI Hub',u.at,t('Capital ','本金 ')+usd(u.capitalUsd)+t(' · value ',' · 价值 ')+usd(u.valueNowUsd)+
      t(' · P&L ',' · 损益 ')+usd(u.pnlUsd)+t(' · realized ',' · 已实现 ')+usd(u.realizedUsd)+t(' · unrealized ',' · 未实现 ')+usd(u.unrealizedUsd),6);
    add('UNI Hub',u.at,fmt(u.heldUni,5)+' UNI'+t(' · average purchase ',' · 平均买价 ')+usd(u.averageBuyPriceUsd)+
      t(' · wallet ',' · 钱包 ')+usd(u.walletValueUsd)+' · LP '+usd(u.lpValueUsd)+t(' · cash ',' · 现金 ')+usd(u.cashUsd)+
      t(' · pending ',' · 待处理 ')+usd(u.pendingValueUsd)+t(' · original ',' · 初始 ')+usd(u.originalUsd)+
      t(' · added ',' · 追加 ')+usd(u.addedUsd)+t(' · withdrawn ',' · 取出 ')+usd(u.withdrawnUsd),5);
  });
  let range;
  if(target){
    range={pair:'UNI / '+target.quote,chain:target.chain,available:false,positionsVerified:!!risk.lpSummary};
    safe('LP Guide',()=>{
      range=compareRange({target,context,policy,risk,now,views:[data['/api/uni?chain=base'],data['/api/uni?chain=bnb'],
        data['/api/uni?view=live']],book:data['/lpbook.json'],market:data['/uni-pool-history.json']});
      if(!range.available)return missing('LP Guide · '+range.pair);
      add('LP Guide',range.at,range.chain+' · '+range.pair+' · '+range.feePct+'% · '+fmt(range.spot,6),8);
      for(const row of range.scenarios)add('LP Guide',range.at,'±'+row.width+'% · '+fmt(row.lower,6)+' – '+fmt(row.upper,6)+
        ' '+target.quote+' · '+usd(range.capital)+t(' simulated · fees/day ',' 模拟 · 日手续费 ')+usd(row.daily)+
        t(' · worst ±15% principal vs holding ',' · ±15% 相对持币最差本金差额 ')+usd(row.downside),7);
    });
  }
  if(want.guide&&!target)safe('LP Guide',()=>guideFacts(context,[data['/api/uni?chain=base'],data['/api/uni?chain=bnb']],
    data['/lpbook.json'],data['/uni-pool-history.json'],policy,settings,now,question,collector,studies));
  if(latest?.performance&&(want.learning||want.lp||want.guide)){
    for(const [name,series] of [['OpenAI',latest.performance.reviewed],[t('Calculator','计算器'),latest.performance.results]])
      for(const days of [1,7,14,30]){
        const m=series?.[days];
        if(m?.count&&finite(m.edgeSum))add(t('Learning','学习记录'),latest.at,name+' · '+days+t('d · paper observations ',' 天 · 模拟次数 ')+
          m.count+t(' · average principal vs holding ',' · 平均本金相对持币 ')+usd(m.edgeSum/m.count),2);
      }
  }
  return {facts:collector.finish(),gate:risk.gate,asOf:stamp(now),positionsVerified:!!risk.lpSummary,...(range?{range}:{})};
}
