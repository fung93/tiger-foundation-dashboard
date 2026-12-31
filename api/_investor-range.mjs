// LP prices, tick rounding and income come from the same calculations as
// LP Guide. A current pool price does not certify fees or account coverage.
import {UNI_CHAINS} from './_uni-config.mjs';
import {PAPER_USD,permitted,usable,positionBand,stressEdge} from './_agent-opportunities.mjs';
import {uniEstimate,uniReadingStatus} from '../uni-core.mjs';
import {tickAtPrice,liquidityForCapital} from '../strategy-core.mjs';
import {buildUniFeeHistory} from '../uni-fee-model.mjs';
import {autoFresh} from './_agent-auto-state.mjs';

export function rangeRequest(question,previous=null){
  // A choice between the last two bands needs new prices and a fresh risk
  // check. Reuse the prior request, never the earlier market reading.
  if(previous?.rangeComparison&&!previous.forgotten&&
    /^(?:so |then |and )?(?:which (?:one|of (?:the|those|these) two|range|band)(?: (?:is (?:better|safer|best)|(?:do|would|should) (?:you|i) (?:choose|pick|use|recommend|suggest)))?|pick one|what (?:do|would) you (?:choose|suggest|recommend)|选哪个|你推荐哪(?:个|一个)|哪个更安全)[?？.。!\s]*$/i.test(question)){
    const scope=rangeRequest(previous.question);
    if(scope)return {...scope,compare:false,goal:/safer|安全/i.test(question)?'room':scope.goal};
  }
  if(!/\branges?\b|\bbands?\b|\bbounds?\b|区间|范围|上下限/i.test(question))return null;
  // A question about an exit or an old position needs the conversation
  // and the ledger. It should not be replaced by a new simulation.
  if(/(?:out(?:side)? (?:of )?(?:the )?range|in range|left (?:the )?range|historical|last week|上周|历史|区间外|超出区间)/i.test(question)&&
    !/suggest|recommend|new range|compare|safer|建议|推荐|比较|新(?:的)?区间/i.test(question))return null;
  const named=question.match(/\bUNI\s*(?:[\/\-:–\u2014／]|\s)\s*(USDC|USDT|DAI|USDbC)\b|\b(USDC|USDT|DAI|USDbC)\s*(?:[\/\-:–\u2014／]|\s)\s*UNI\b/i);
  if(!named)return null;
  const quote=(named[1]||named[2]).toUpperCase();
  const chain=question.match(/\b(base|bnb|bsc|katana|ethereum|arbitrum|polygon|optimism|solana|robinhood)\b/i)?.[1]?.toLowerCase();
  const fee=question.match(/\b(0\.\d+|1(?:\.0+)?)\s*%/);
  const amount=question.replace(/(\d),(?=\d{3}\b)/g,'$1').match(/\$\s*([\d.]+)|([\d.]+)\s*(?:usd\b|美元)/i);
  // Explicit start/end requests have their own LP Guide calculation.
  if(/(?:range|from|between|区间|范围)\s*(?:of|is|为|:|：)?\s*\$?[\d.]+\s*(?:-|–|to|and|至|到)\s*\$?\d/i.test(question))return null;
  const safety=/\bsaf(?:e|er|est|ety)\b|lower risk|low maintenance|fewer (?:exits|resets)|安全|稳健|低风险|少调整/i.test(question);
  const income=!safety&&/(?:maximi[sz]e|highest|higher|most|more|best|maximum)\s+(?:daily\s+)?(?:fees?|apr|income|yield)|(?:收益|手续费)最高|最高(?:收益|手续费)/i.test(question);
  const compare=!safety&&!income&&/compare|comparison|vs\.?|versus|比较|对比/i.test(question)&&
    !/suggest|recommend|pick|choose|which|推荐|建议|选哪/i.test(question);
  return {quote,goal:income?'fees':'room',compare,chain:chain==='bsc'?'bnb':chain,fee:fee?Math.round(Number(fee[1])*10000):null,
    capital:amount?Number(amount[1]||amount[2]):PAPER_USD};
}

function matchingQuote(p,view,target,constraints,now){
  const network=UNI_CHAINS[p?.chain],chain=Array.isArray(view?.chains)&&view.chains.find(c=>c?.key===p?.chain);
  if(!network||!chain?.quoteComplete||!['fresh','partial'].includes(chain.status)||p.retained||
    !['fresh','partial'].includes(p.status)||!Number.isSafeInteger(p.block)||p.block!==chain.block||
    !Number.isSafeInteger(p.at)||p.at!==chain.at||p.at>1e11||p.at<=0||!autoFresh(new Date(p.at*1000).toISOString(),now)||
    !usable(p)||!permitted(p,constraints)||target.chain&&target.chain!==p.chain||target.fee!==null&&target.fee!==p.fee)return false;
  const base=p['token'+p.baseIndex],quote=p['token'+(1-p.baseIndex)];
  const same=(a,b)=>b&&a.symbol===b.symbol&&a.address.toLowerCase()===b.address&&a.decimals===b.decimals;
  return same(base,network.uni)&&same(quote,network.stables.find(t=>t.symbol.toUpperCase()===target.quote))&&
    Math.abs(tickAtPrice(p.price,p)-p.tick)<=1.01&&Math.abs(2*Math.log(p.sqrtPrice)/Math.log(1.0001)-p.tick)<=1.01;
}

// Ask for history only on plausible chains. Silence from an RPC is not
// proof that a pool is absent, so use both readers if discovery fails.
export function rangeChains(target,live,now){
  const chains=['base','bnb'].filter(key=>!target.chain||key===target.chain);
  if(target.chain||!Array.isArray(live?.pools)||!Array.isArray(live.chains))return chains;
  const matches=chains.filter(key=>live.pools.some(p=>p?.chain===key&&matchingQuote(p,live,target,{},now)));
  if(!matches.length)return chains;
  return chains.filter(key=>matches.includes(key)||!live.chains.some(c=>c?.key===key&&c.quoteComplete===true&&
    Number.isSafeInteger(c.at)&&Math.abs(now-c.at*1000)<90000));
}

// The comparison is about the shape of a band, never permission to trade.
// For a defensive request, maximise the smaller distance to either exit.
// Only an explicit fee objective can prefer income over room to move.
export function selectBand(rows,spot,goal){
  const room=row=>Math.min(spot-row.lower,row.upper-spot);
  const fees=goal==='fees'&&rows.every(r=>Number.isFinite(r.daily))&&rows.some(r=>r.daily>0);
  const [best]=[...rows].sort((a,b)=>(fees?b.daily-a.daily:0)||room(b)-room(a)||b.downside-a.downside);
  return {width:best.width,goal:fees?'fees':'room'};
}

export function compareRange({target,views,context,risk,policy,now,book,market}){
  const unknown={pair:'UNI / '+target.quote,chain:target.chain||null,quote:target.quote,
    positionsVerified:!!risk.lpSummary,available:false};
  const constraints=policy.constraints||{};
  if(risk.gate==='policy'||constraints.minLiquidReserveUsd>0||Object.keys(constraints.exposureLimits||{}).length||
    constraints.allowedAnalysisTypes?.length&&!constraints.allowedAnalysisTypes.includes('lp'))
    return {...unknown,restricted:true};
  if(!(target.capital>0&&target.capital<=1e9))return {...unknown,invalidAmount:true};
  const candidates=[];
  for(const view of views)for(const p of Array.isArray(view?.pools)?view.pools:[]){
    if(!matchingQuote(p,view,target,constraints,now))continue;
    const held=risk.lpSummary&&context.tracking?.positions?.find(x=>x.chain===p.chain&&x.pool?.toLowerCase()===p.pool.toLowerCase());
    // A verified fee-growth interval is independently sufficient in LP
    // Guide. The volume log can lag. Never substitute retained fee history.
    const window=p.feeWindow;
    const full=!p.feeHistoryRetained&&window?.toTs===p.at&&window.toBlock===p.block&&
      window.fromTs===p.at-window.seconds&&Number.isSafeInteger(window.fromBlock)&&window.fromBlock>=0&&window.fromBlock<p.block&&
      uniReadingStatus(p,{now:now/1000}).fees&&
      (window.method==='fee_growth'||window.method==='swap_fee_lower_bound'&&p.status==='fresh'&&
        !p.tradingRetained&&p.tradingWindow?.toTs===p.at&&p.tradingWindow.fromTs===window.fromTs);
    candidates.push({p,held,full:!!full});
  }
  // Match a held pool before choosing a different fee tier. A quote-only
  // response can still support a price comparison without a fee projection.
  candidates.sort((a,b)=>Number(!!b.held)-Number(!!a.held)||Number(b.full)-Number(a.full)||
    (b.p.tvlUsd||0)-(a.p.tvlUsd||0)||b.p.at-a.p.at);
  if(!candidates.length)return unknown;
  const {p,held,full}=candidates[0];
  let history;
  if(full&&book)try{history=buildUniFeeHistory(book);}catch{}
  const scenarios=[];
  for(const width of [20,10]){
    const input={mode:'balanced',amount:target.capital,lowerPrice:p.price*(1-width/100),upperPrice:p.price*(1+width/100)};
    const calc=uniEstimate(full?p:{...p,feeWindow:null},input,{now:Math.floor(now/1000),history,market:full?market:null});
    if(calc.error||!calc.inRange)continue;
    const {lowerPrice:lower,upperPrice:upper,tickLower:low,tickUpper:high}=calc.range;
    const pos=liquidityForCapital(target.capital,low,high,p);
    if(!pos)continue;
    const downside=stressEdge(p,{low,high,liquidity:pos.liquidity,units:[pos.amount0,pos.amount1]});
    if(![lower,upper,downside].every(Number.isFinite)||!(lower<p.price&&p.price<upper))continue;
    scenarios.push({width,lower,upper,downside,daily:full&&Number.isFinite(calc.feesPerDay)?calc.feesPerDay:null});
  }
  if(!scenarios.length)return unknown;
  return {...unknown,available:true,at:p.at*1000,chain:p.chain,feePct:p.fee/10000,spot:p.price,
    capital:target.capital,position:held?positionBand(held,now):null,matchingPool:!!held,scenarios,
    compare:target.compare,requestedGoal:target.goal,choice:selectBand(scenarios,p.price,target.goal)};
}

const price=n=>Number(n.toPrecision(6)).toString();
const money=n=>(n<0?'−':'')+'$'+Math.abs(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const stamp=ms=>new Date(ms+28800000).toISOString().slice(0,16).replace('T',' ')+' MYT';

const pct=n=>(100*n).toFixed(1)+'%';
const bounds=row=>price(row.lower)+' – '+price(row.upper);
function loanWarning(loan,zh){
  if(!loan||![loan.minimumHealth,loan.maxLtvPct].every(Number.isFinite))return zh?'请先在风险页查看借贷警报。':'Check the loan alert in Risk first.';
  const stress=!loan.breach;
  const health=stress?loan.stressed:loan.health,ltv=loan.ltvPct/(stress ? .85 : 1);
  const name=loan.market.toUpperCase().replace('-',' / ').replace('AVKAT','avKAT');
  const threshold=health<loan.minimumHealth?
    (zh?'健康度 '+price(health)+' 低于下限 '+price(loan.minimumHealth):
      'loan health '+price(health)+' is below the minimum of '+price(loan.minimumHealth)):
    (zh?'贷款价值比 '+price(ltv)+'% 高于上限 '+price(loan.maxLtvPct)+'%':
      'loan-to-value '+price(ltv)+'% is above the limit of '+price(loan.maxLtvPct)+'%');
  if(stress)return zh?name+' 目前在限制内。模拟抵押品下跌 15% 时，'+threshold+'。':
    name+' is within limits now. In the 15% collateral drop test, '+threshold+'.';
  return zh?name+' 目前'+threshold+'。':name+' '+threshold+' now.';
}

export const currentRange=(r,now)=>!!r?.available&&autoFresh(new Date(r.at).toISOString(),now);

// The market can support a price-band preference even while borrowing or
// missing data prevents a recommendation to fund it. Never let prose turn
// that conditional choice into an instruction to trade.
export function rangeAnswer(evidence,commentary,zh,now){
  const {range:r,lastPositionCheck}=evidence;
  const t=(en,cn)=>zh?cn:en;
  if(r.restricted||evidence.gate==='policy')return t('Your investment limits exclude this LP comparison.','您的投资限制不允许比较这个 LP。');
  if(r.invalidAmount)return t('Enter a positive simulation amount of up to $1 billion.','请输入不超过十亿美元的正数模拟金额。');
  const gate=r.accountUntil<=now?'incomplete':evidence.gate;
  const current=currentRange(r,now);
  const held=r.position&&autoFresh(new Date(r.position.at).toISOString(),now)?r.position:null;
  const lines=[];
  if(current){
    const choice=r.choice||selectBand(r.scenarios,r.spot,'room');
    const pick=r.scenarios.find(s=>s.width===choice.width);
    const other=r.scenarios.find(s=>s!==pick);
    const fees=choice.goal==='fees';
    const unit=r.quote+t(' per UNI',' / UNI');
    const moreRoom=held?.inRange&&held.lower<=pick.lower&&held.upper>=pick.upper;
    const keep=gate==='clear'&&!r.compare&&!fees&&moreRoom;
    const up=pick.upper/r.spot-1,down=1-pick.lower/r.spot;
    const goal=fees?t('higher estimated fees','提高预计手续费收入'):t('fewer exits','减少出界');
    if(keep)lines.push(t('I’d keep your current range of ','我会保留您现有的区间 ')+bounds(held)+' '+unit+'. '+
      t('It already gives at least as much room on both sides as either simulation.','它在两个方向上都至少与两种模拟一样宽。'));
    else if(!r.compare){
      const band=bounds(pick)+' '+unit;
      if(zh)lines.push((gate==='clear'?'我的区间建议为 ':gate==='debt'?'以后重设时，我会选 ':'模拟首选区间为 ')+band+'，目标是'+goal+'。');
      else if(gate==='debt')lines.push('For a later reset, I’d pick '+band+'.');
      else lines.push((gate==='clear'?'I’d choose ':'My simulation pick is ')+band+' for '+goal+'.');
    }else for(const row of r.scenarios)lines.push('±'+row.width+'% · '+bounds(row)+' '+unit);
    if(gate==='debt')lines.push(t('Wait before adding liquidity. ','暂缓增加流动性。')+loanWarning(r.loanWarning,zh));
    else if(gate!=='clear')lines.push(t('Market comparison only. Wait for a fresh account check before adding liquidity.',
      '仅为市场模拟。请等账户检查通过后再考虑增加流动性。'));
    lines.push('',r.pair+' · '+(r.chain==='bnb'?'BNB Chain':'Base')+' · '+r.feePct+'% · '+stamp(r.at),
      t('Spot ','现价 ')+price(r.spot)+' '+unit);
    if(held&&!keep)lines.push(t('Your range ','您的区间 ')+bounds(held)+
      (held.inRange===true?t(' · in range',' · 区间内'):held.inRange===false?t(' · out of range',' · 区间外'):''));
    if(!keep&&held?.inRange&&held.lower<r.spot&&held.upper>r.spot){
      // Both distances use the same pool spot so readings a few blocks apart
      // cannot distort the comparison.
      const rise=pct(held.upper/r.spot-1)+' → '+pct(up),fall=pct(1-held.lower/r.spot)+' → '+pct(down);
      lines.push(t('Room to rise ','上涨空间 ')+rise+t(' · room to fall ',' · 下跌空间 ')+fall+
        (r.compare?' (±'+pick.width+'%)':''));
    }else if(!keep&&!r.compare)lines.push(t('From spot this allows a ','按现价可上涨 ')+pct(up)+
      t(' rise or a ',' 或下跌 ')+pct(down)+t(' fall before fees stop.','，超出区间后不再赚取手续费。'));
    lines.push('',t('Simulation per ','模拟本金 ')+money(r.capital)+t(' before costs','，未扣费用'));
    if(!keep&&!r.compare&&other&&r.scenarios.length===2&&down>.15&&up>.15&&(other.lower>r.spot*.85||other.upper<r.spot*1.15))
      lines.push(t('Only this band covers both a 15% rise and a 15% fall.','只有这个区间能同时容纳 15% 的涨幅和跌幅。'));
    if(other&&pick.downside<0&&other.downside<0){
      lines.push(t('In the ±15% test, the worst shortfall vs holding before fees was ',
        '模拟涨跌 15%，未计手续费时，相比持币的最大差额为 ')+money(-pick.downside)+' (±'+pick.width+'%)'+
        t(' versus ','，对比 ')+money(-other.downside)+' (±'+other.width+'%).');
    }
    if(r.scenarios.every(x=>Number.isFinite(x.daily))){
      lines.push(t('Estimated gross fees per day in range · ','区间内每日预计手续费 · ')+
        [pick,other].filter(Boolean).map(s=>money(s.daily)+' (±'+s.width+'%)').join(' · '));
    }else lines.push(t('Fee history is incomplete, so daily earnings are unknown.',
      '手续费历史不完整，暂无日收益估算。'));
    if(!fees&&r.requestedGoal==='fees')lines.push(t('I can compare exit risk but cannot verify a higher fee estimate.',
      '目前可比较出界风险，无法核实哪个区间手续费更高。'));
    // Keep a relevant model explanation, never an invented target or a
    // competing selection. The second band's prices remain in Dashboard readings.
    const useful=commentary&&/range|band|fee|volatilit|price|liquidity|区间|范围|手续费|价格|波动|流动性/i.test(commentary)
      && !/[0-9$%]|health|collateral|borrow|liquidat|loan|leverag|debt|phishing|vulnerab|exploit|news|position|your (?:open |existing |current )?LP|no (?:open |active )?LP|guarantee|risk.free|\bsafe\b|抵押|借贷|健康度|清算|漏洞|钓鱼|持仓|无风险|绝对安全|稳赚/i.test(commentary)
      && !/\b(?:choose|pick|prefer|recommend|switch|rebalance|enter|buy|sell|move funds)\b|选择|推荐|换仓|买入|卖出/i.test(commentary)
      && (gate==='clear'||!/\b(?:you|your|should|deposit|invest|open|add|fund|deploy|provide)\b|建议|应该|您|你|开仓|建仓|投入|增加流动性/i.test(commentary));
    if(useful&&!keep)lines.push('',commentary);
  }else{
    lines.push(t('I couldn’t verify a current ','无法核实最新的 ')+r.pair+
      (r.chain?' ('+r.chain+')':'')+t(' pool price. I can’t calculate reliable bounds yet.',' 资金池价格，暂时无法可靠计算上下限。'));
    if(gate==='debt')lines.push(loanWarning(r.loanWarning,zh));
  }
  if(!r.positionsVerified||r.position&&!held){
    lines.push(t('Your current LP positions are unverified.','当前 LP 持仓尚未核实。'));
    if(lastPositionCheck)lines.push(t('Last verified LP count · ','上次核实 LP 数量 · ')+lastPositionCheck.open+' · '+stamp(lastPositionCheck.at));
  }
  return lines.join('\n');
}
