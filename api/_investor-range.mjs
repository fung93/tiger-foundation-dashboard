// LP prices, tick rounding and income come from the same calculations as
// LP Guide. A current pool price does not certify fees or account coverage.
import {UNI_CHAINS} from './_uni-config.mjs';
import {PAPER_USD,permitted,usable,positionBand,stressEdge} from './_agent-opportunities.mjs';
import {uniEstimate,uniReadingStatus} from '../uni-core.mjs';
import {tickAtPrice,priceAtTick,liquidityForCapital} from '../strategy-core.mjs';
import {entryRequest,entryQuote,entryAnswer} from './_investor-entry.mjs';
import {isCollectionQuestion} from './_investor-fees.mjs';
import {buildUniFeeHistory} from '../uni-fee-model.mjs';
import {autoFresh} from './_agent-auto-state.mjs';

// Keep only the pool identity and simulation inputs between turns. Quotes, tick bounds,
// balances, fees and account limits always come from a new reading.
const pairPattern=/\bUNI\s*(?:[\/\-:–—／]|\s)\s*(USDC|USDT|DAI|USDbC)\b|\b(USDC|USDT|DAI|USDbC)\s*(?:[\/\-:–—／]|\s)\s*UNI\b/i;
const rangeWords=/\b(?:ranges?|bands?|bounds?)\b|区间|范围|上下限/i;
const quoteOf=q=>{const match=q.match(pairPattern);return (match?.[1]||match?.[2])?.toUpperCase();};
const chainOf=q=>q.match(/\b(base|bnb|bsc|katana|ethereum|arbitrum|polygon|optimism|solana|robinhood)\b/i)?.[1].toLowerCase().replace(/^bsc$/,'bnb');
export const customBounds=/(?:ranges?|from|between|区间|范围)\s*(?:of|is|为|:|：)?\s*\$?(\d+(?:\.\d+)?)\s*(?:-|–|—|to|and|至|到)\s*\$?(\d+(?:\.\d+)?)/i;
const safer=/\bsaf(?:e|er|est|ety)\b|lower risk|low maintenance|fewer (?:exits|resets)|安全|稳健|低风险|少调整/i;
const income=/(?:maximi[sz]e|highest|higher|most|more|best|maximum)\s+(?:daily\s+)?(?:fees?|apr|income|yield)|(?:pays?|earns?|yields?) (?:the )?(?:most|more)|(?:收益|手续费)最高|最高(?:收益|手续费)|哪个.*(?:赚|收益|手续费).*高/i;
const selection=/\b(?:suggest\w*|recommend\w*|pick|choose|propose|set|reset|move to|new|ideal|optimal|optimi[sz]e|best|better|safer|wider|narrower)\b|what range (?:should|would)|建议|推荐|帮我选|新(?:的)?区间|更安全|最佳/i;
const comparing=/\b(?:compare|comparison|vs|versus)\b|比较|对比/i;

// Only cross-check the owner's own LP. A salary or target price range
// should never pull the answer back to an old position.
function ownBand(q){
  return rangeWords.test(q)&&/\b(?:my|our|mine|am i)\b|#\d+|我的|我现在/i.test(q)&&
    /\b(?:lp|pool|liquidity|uni|in range|out of range|my (?:current |actual )?(?:range|band|bounds))\b|#\d+|\w\s*[\/／]\s*\w|我的(?:当前)?区间|流动性|我现在.*区间/i.test(q);
}
export function widthQuestion(q){
  return ownBand(q)&&/^(?:why (?:is|does)|为什么|我的.*为什么)/i.test(q.trim())&&
    /\b(?:wide|narrow|tight)\b|宽|窄/i.test(q)&&!/\b(?:should|would|suggest|recommend|and|compare)\b|应该|建议|推荐/i.test(q);
}
export function heldRangeQuery(question){
  if(!ownBand(question)||widthQuestion(question))return false;
  if(/\b(?:why|explain|should|would|if|was|were|did|could|last|previous|old|historical|earn\w*|fees?|how|risk|safe|worth|change|exit\w*|compare|and|close|near|distance|far|wide|narrow|mean|meaning|best|worst|profit)\b|为什么|如果|应该|建议|上次|风险|收益|手续费/i.test(question))return false;
  return /^(?:what(?:'s|’s| is| are)|show|tell|remind|am i|is my|give me|我的|我现在)/i.test(question.trim());
}
export function heldBands(question,positions,now){
  const quote=quoteOf(question),chain=chainOf(question),id=question.match(/#(\d+)/)?.[1];
  const otherPair=question.match(/\b([a-z][\w.]+)\s*[\/／]\s*([a-z][\w.]+)\b/i)?.slice(1).map(s=>s.toUpperCase());
  return (positions||[]).flatMap(p=>{
    if(!/^\d+$/.test(String(p.id))||id&&String(p.id)!==id||chain&&p.chain!==chain)return [];
    const band=positionBand(p,now);
    if(!band||quote&&band.pair.toUpperCase()!=='UNI / '+quote)return [];
    const pair=band.pair.toUpperCase().split(' / ');
    if(otherPair&&!pair.every(s=>otherPair.includes(s)))return [];
    const token=question.match(/\b(?:ETH|WETH|BTC|WBTC|KAT|UNI|SOL)\b/i)?.[0]?.toUpperCase();
    if(!quote&&!otherPair&&token&&!pair.includes(token))return [];
    return [{...band,id:String(p.id)}];
  });
}

function followUp(q,prior,capital){
  const text=q.replace(/^(?:(?:so|then|and|ok)[, ]+)+/i,'').replace(/[?？.。!\s]+$/,'');
  const pick=/^(?:which (?:one|of (?:the|those|these) two|range|band)(?: (?:is (?:better|safer|best)|(?:do|would|should) (?:you|i) (?:choose|pick|use|recommend|suggest)))?|pick one|what (?:do|would) you (?:choose|suggest|recommend)|选哪个|你推荐哪(?:个|一个)|哪个更安全)$/i;
  const propose=/^(?:(?:can you |please )?(?:suggest|recommend|pick|choose) (?:a |the )?(?:new |safer |better |wider |narrower )?(?:range|band|one)|what (?:range|band) (?:would you (?:choose|recommend|suggest|use)|should i (?:use|set))|推荐一个(?:更安全的)?区间)$/i;
  if(propose.test(text))return {...prior,held:false,compare:false,goal:'room'};
  if(prior.held)return null;
  if(pick.test(text))return {...prior,compare:false,goal:safer.test(text)?'room':prior.goal};
  const fees=/^(?:which (?:one |band |range )?(?:pays?|earns?|yields?|makes?|has|gives?|would earn|would pay) (?:the )?(?:most|more|higher|highest)(?: (?:daily )?(?:fees?|income|yield|apr))?|哪个(?:区间)?(?:的)?(?:手续费|收益)(?:更|最)?高)$/i;
  const daily=/^(?:how (?:much|about) (?:in )?(?:daily )?fees|how much (?:would|will|could) i (?:earn|make)(?: (?:per day|daily|a day))?|(?:the )?(?:daily )?fees|那手续费呢|每天能赚多少)$/i;
  if(fees.test(text)||daily.test(text))return {...prior,goal:fees.test(text)&&prior.goal!=='guarded'?'fees':prior.goal,compare:true,followUp:'fees'};
  const resize=/^(?:(?:what|how) (?:about|if)|with|for|try|use|recalculate (?:for|with)|show me|那|如果|换成)?\s*(?:i (?:use|put|deposit|invest|add) )?(?:\$\s*)?\d+(?:\.\d+)?(?:\s*(?:usd|usdc|美元))?(?: in (?:it|that|this|that range|the same pool))?(?: instead|呢)?$/i;
  if(capital!==null&&resize.test(text))return {...prior,capital,followUp:'amount'};
  const why=/^(?:why(?: (?:that|this|the (?:wider|narrower)) (?:one|band|range))?|why (?:that|so)|what(?:'s| is) the (?:downside|trade-off|tradeoff)|为什么|为什么选这个)$/i;
  if(why.test(text))return {...prior,explain:true};
  return null;
}

export function rangeRequest(question,previous=null){
  const q=question.trim().replace(/(\d),(?=\d{3}\b)/g,'$1');
  if(isCollectionQuestion(q))return null;
  const quote=quoteOf(q),chain=chainOf(q);
  const tier=q.match(/\b(0\.\d+|1(?:\.0+)?)\s*%/);
  const fee=tier?Math.round(Number(tier[1])*10000):null;
  const amount=q.match(/\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:usdc?\b|美元)/i);
  const capital=amount?Number(amount[1]||amount[2]):null;
  const prior=previous&&!previous.forgotten&&(previous.rangeScope||
    previous.rangeComparison&&rangeRequest(previous.question));
  const entry=!heldRangeQuery(q)&&!widthQuestion(q)&&entryRequest(q,{prior,quote,chain,fee,capital});
  if(entry)return entry;
  if(customBounds.test(q)||/\d\s*[-–—]\s*\$?\d/.test(q))return null;
  if(!quote)return prior&&!prior.side?followUp(q,prior,capital):null;
  if(!rangeWords.test(q))return null;
  // Require a request for a choice, comparison, or a short calculator
  // query. Mentioning the pair in a question about past fees is not enough.
  const description=/^(?:why|explain|define|what happened|how (?:does|did)|when|did|was|were)\b|为什么|解释|什么意思/i.test(q);
  const historical=/\b(?:last week|historical|yesterday|used to|did|was|were)\b|历史|上周|上次|昨天/i.test(q);
  const existing=/\b(?:my|our|existing|actual|current|in range|out of range|outside)\b|#\d+|我的|现有|目前|现在|当前|区间外/i.test(q);
  const explicit=/\b(?:suggest\w*|recommend\w*|pick|choose|propose|reset|new range|new band|would you|should i (?:set|use))\b|建议|推荐|帮我选|新(?:的)?区间/i.test(q);
  if(description||!explicit&&(historical||existing&&!comparing.test(q)))return null;
  const goal=income.test(q)?(safer.test(q)?'guarded':'fees'):'room';
  const compare=comparing.test(q)&&!safer.test(q)&&goal!=='fees'&&!explicit&&!/which|选哪/i.test(q);
  const short=q.replace(pairPattern,'').replace(/\b(?:lp|guide|ranges?|bands?|base|bnb|bsc|on|for|in|what|usdc?|please)\b|区间|范围|的|[\s$%\d.,?!？。]/ig,'')==='';
  if(!explicit&&!short&&!comparing.test(q)&&!safer.test(q)&&!income.test(q)&&!selection.test(q))return null;
  return {quote,goal,compare,chain,fee,capital:capital??PAPER_USD};
}

// A factual range read establishes the subject for “suggest a safer one”,
// never a prior recommendation or a price that can be reused.
export function conversationRange(target,holdings,range){
  if(target){
    const {quote,chain,fee,capital,goal,compare}=target;
    // A change in TVL must not silently switch chains or fee tiers during
    // a follow-up like “what if I use $2,500?”.
    return {quote,chain:range?.chain||chain,fee:Number.isFinite(range?.feePct)?Math.round(range.feePct*10000):fee,capital,goal,compare,
      ...(target.side?{side:target.side,limit:target.limit}:{})};
  }
  if(holdings?.length===1){
    const {pair,chain}=holdings[0],quote=quoteOf(pair);
    if(quote)return {quote,chain,fee:null,capital:PAPER_USD,goal:'room',compare:false,held:true};
  }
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
  if(goal==='guarded'){
    const covered=rows.filter(r=>r.lower<spot*.85&&r.upper>spot*1.15);
    if(!covered.length)return null;
    return selectBand(covered,spot,'fees');
  }
  const fees=goal==='fees'&&rows.every(r=>Number.isFinite(r.daily))&&rows.some(r=>r.daily>0);
  const [best]=[...rows].sort((a,b)=>(fees?b.daily-a.daily:0)||room(b)-room(a)||b.downside-a.downside);
  return {width:best.width,goal:fees?'fees':'room'};
}

export function compareRange({target,views,context,risk,policy,now,book,market}){
  const unknown={pair:'UNI / '+target.quote,chain:target.chain||null,quote:target.quote,
    ...(target.side?{side:target.side,intent:target.intent,limit:target.limit,scenario:target.scenario,asksToken:target.asksToken}:{}),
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
  // A newer price can flip a single-token deposit into a two-token one.
  // Never use an older quote for that pool to obtain a fee projection.
  const current=target.side?candidates.filter(({p})=>!candidates.some(({p:q})=>
    p.chain===q.chain&&(q.block>p.block||q.at>p.at))):candidates;
  current.sort((a,b)=>Number(!!b.held)-Number(!!a.held)||Number(b.full)-Number(a.full)||
    (b.p.tvlUsd||0)-(a.p.tvlUsd||0)||b.p.at-a.p.at);
  if(!current.length)return unknown;
  const {p,held,full}=current[0];
  let history;
  if(full&&book)try{history=buildUniFeeHistory(book);}catch{}
  const pool=full?p:{...p,feeWindow:null},options={now:Math.floor(now/1000),history,market:full?market:null};
  const marketQuote={...unknown,available:true,at:p.at*1000,chain:p.chain,feePct:p.fee/10000,spot:p.price,capital:target.capital};
  if(target.side){
    const entry=entryQuote(pool,target,options);
    return entry?{...marketQuote,entry,followUp:target.intent==='entry'?undefined:target.intent}:unknown;
  }
  const scenarios=[];
  for(const width of (target.goal==='guarded'?[20,15,10]:[20,10])){
    const input={mode:'balanced',amount:target.capital,lowerPrice:p.price*(1-width/100),upperPrice:p.price*(1+width/100)};
    if(width===15){
      // Both stress prices must be strictly inside after tick rounding,
      // including pools where the quote token sorts first.
      const ticks=[input.lowerPrice,input.upperPrice].map(x=>tickAtPrice(x,p)/p.tickSpacing);
      const edges=[Math.ceil(Math.min(...ticks))-1,Math.floor(Math.max(...ticks))+1].map(i=>priceAtTick(i*p.tickSpacing,p));
      input.lowerPrice=Math.min(...edges);
      input.upperPrice=Math.max(...edges);
    }
    const calc=uniEstimate(pool,input,options);
    if(calc.error||!calc.inRange)continue;
    const {lowerPrice:lower,upperPrice:upper,tickLower:low,tickUpper:high}=calc.range;
    const pos=liquidityForCapital(target.capital,low,high,p);
    if(!pos)continue;
    const downside=stressEdge(p,{low,high,liquidity:pos.liquidity,units:[pos.amount0,pos.amount1]});
    if(![lower,upper,downside].every(Number.isFinite)||!(lower<p.price&&p.price<upper))continue;
    scenarios.push({width,lower,upper,downside,daily:full&&Number.isFinite(calc.feesPerDay)?calc.feesPerDay:null});
  }
  if(!scenarios.length)return unknown;
  const choice=selectBand(scenarios,p.price,target.goal);
  if(!choice)return unknown;
  return {...marketQuote,position:held?positionBand(held,now):null,matchingPool:!!held,scenarios,
    compare:target.compare,followUp:target.explain?'why':target.followUp,requestedGoal:target.goal,choice};
}

const price=n=>Number(n.toPrecision(6)).toString();
const money=n=>(n<0?'−':'')+'$'+Math.abs(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const stamp=ms=>new Date(ms+28800000).toISOString().slice(0,16).replace('T',' ')+' MYT';

const pct=n=>(100*n).toFixed(1)+'%';
const bounds=row=>price(row.lower)+' – '+price(row.upper);
function guardedAnswer(r,gate,zh){
  const t=(en,cn)=>zh?cn:en;
  const pick=r.scenarios.find(s=>s.width===r.choice.width);
  const covered=r.scenarios.filter(s=>s.lower<r.spot*.85&&s.upper>r.spot*1.15);
  const rate=s=>pct(s.daily*365/r.capital);
  const verified=covered.length>=2&&covered.every(s=>Number.isFinite(s.daily));
  const tier=(r.chain==='bnb'?'BNB Chain':'Base')+' · '+r.feePct+'%';
  const lines=[t('I’d consider ','我会模拟 ')+bounds(pick)+' '+r.quote+t(' per UNI',' / UNI')+' ('+tier+').'];
  lines.push(t('I treated “safe” as staying in range through a 15% move either way from '+price(r.spot)+'. You can still lose money.',
    '这里用现价 '+price(r.spot)+' 上下波动 15% 作为筛选条件。留在区间内仍可能亏损。'));
  if(verified){
    const alt=covered.find(s=>s!==pick);
    lines.push(t('On '+money(r.capital)+', that’s about '+money(pick.daily)+'/day in range, or '+rate(pick)+' gross fee APR. The other range that passed ('+
      bounds(alt)+') came to '+rate(alt)+'. These are estimates for this pool before costs.',
      '按 '+money(r.capital)+' 测算，在区间内预计每天 '+money(pick.daily)+'，手续费年化 '+rate(pick)+'。另一个合格区间 '+bounds(alt)+' 预计为 '+rate(alt)+'。仅比较本池测算的区间，未扣成本。'));
    const narrow=r.scenarios.find(s=>s.width===10);
    if(narrow&&Number.isFinite(narrow.daily)&&narrow.daily>pick.daily)
      lines.push(t('The ±10% estimate is higher at '+rate(narrow)+', but that range fails the 15% test.',
        '±10% 区间预计年化更高，为 '+rate(narrow)+'，但未通过 15% 测试。'));
  }else lines.push(t('I can’t verify enough fee history to rank those ranges by APR.',
    '手续费记录不足，无法核实哪个区间年化最高。'));
  lines.push(t('This range requires both UNI and '+r.quote+'.','该区间需要同时存入 UNI 和 '+r.quote+'。'));
  if(gate!=='clear')lines.push(gate==='debt'?t('Review the loan alert before adding liquidity.','增加流动性前请先查看借贷警报。'):
    t('Wait for a fresh account check before adding liquidity.','增加流动性前请等待账户数据更新。'));
  return lines.join('\n\n');
}
// Preserve a natural answer containing the verified boundaries. If the
// model substitutes a simulation, loan target or unrelated news, recover
// the answer from this turn's fresh LP Book record only.
export function checkedHoldingAnswer(bands,answer,zh,now,explainWidth=false){
  const fresh=bands.filter(b=>autoFresh(new Date(b.at).toISOString(),now));
  if(!fresh.length)return zh?'我还无法从 LP 账本核实这个持仓的当前区间。':'I couldn’t verify this position’s current range in LP Book.';
  const unrelated=/loan|debt|health|collateral|phishing|simulat|recommend|would pick|借贷|抵押|健康度|模拟|推荐/i.test(answer);
  if(explainWidth){
    if(!unrelated&&/width|wide|narrow|tight|concentrat|liquidity|宽|窄|集中|流动性/i.test(answer))return answer;
    const [b]=fresh;
    if(fresh.length===1&&b.inRange){
      const down=Math.abs(b.toLowerPct).toFixed(1)+'%',up=Math.abs(b.toUpperPct).toFixed(1)+'%';
      return zh?'现价距离下限还有 '+down+' 的跌幅，距离上限还有 '+up+' 的涨幅。较宽的区间可以容纳更大的价格波动，代价是现价附近的流动性比较分散。':
        'From the current price, there’s room for a '+down+' fall or a '+up+' rise. A wider range can keep earning fees through larger moves, but spreads the same deposit more thinly.';
    }
  }
  const numbers=(answer.match(/\d+(?:\.\d+)?/g)||[]).map(Number);
  const matches=n=>numbers.some(x=>x===n||x===Number(price(n))||x===Number(n.toFixed(4))||n>=1&&x===Number(n.toFixed(2)));
  if(!unrelated&&fresh.every(b=>matches(b.lower)&&matches(b.upper)))return answer;
  return fresh.map(b=>{
    const unit=b.pair.split(' / ').reverse().join(zh?' / ':' per ');
    const network=b.chain==='bnb'?'BNB Chain':b.chain[0].toUpperCase()+b.chain.slice(1);
    const head=b.pair+' #'+b.id+' ('+network+')';
    const status=b.inRange===true?(zh?'，仍在区间内':', inside the range'):b.inRange===false?(zh?'，已在区间外':', outside the range'):'';
    return zh?head+' 的区间是 '+bounds(b)+' '+unit+'。现价 '+price(b.price)+status+'。':
      head+' runs from '+price(b.lower)+' to '+price(b.upper)+' '+unit+'. Spot is '+price(b.price)+status+'.';
  }).join('\n');
}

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

// A follow-up asking only about money gets the repriced amounts first.
// The complete calculations remain accessible in Dashboard readings.
function dailyComparison(r,zh){
  if(r.scenarios.length!==2||!r.scenarios.every(s=>Number.isFinite(s.daily)))
    return zh?'手续费记录不完整，暂时无法比较这两个区间的每日收益。':'I can’t compare the daily fees yet because the fee history is incomplete.';
  const [a,b]=[...r.scenarios].sort((x,y)=>y.daily-x.daily);
  const width=s=>'±'+s.width+'%';
  const delta=money(a.daily-b.daily);
  const gap=delta==='$0.00'?(zh?'两者按美分计算基本相同。':'They’re effectively tied to the nearest cent.'):
    (zh?width(a)+' 每天预计多 '+delta+'。':width(a)+' earns an estimated '+delta+' more per day.');
  if(zh)return '模拟本金 '+money(r.capital)+'，在区间内 '+width(a)+' 每日预计手续费 '+money(a.daily)+'，'+width(b)+' 为 '+money(b.daily)+'。'+gap+'未扣成本，价格出界后停止赚取手续费。';
  if(r.followUp==='fees')return gap+' On '+money(r.capital)+', that’s '+money(a.daily)+' at '+width(a)+' versus '+money(b.daily)+' at '+width(b)+' per day, before costs and only while in range.';
  return 'For '+money(r.capital)+', I estimate '+money(a.daily)+' a day at '+width(a)+' and '+money(b.daily)+
    ' at '+width(b)+'. '+gap+' These are gross fees while in range. Fees stop outside the band.';
}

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
  if(r.side)return entryAnswer(r,current,gate,zh,commentary);
  if(current&&r.requestedGoal==='guarded')return guardedAnswer(r,gate,zh);
  const useful=commentary&&/range|band|fee|volatilit|price|liquidity|区间|范围|手续费|价格|波动|流动性/i.test(commentary)
      && !/[0-9$%]|health|collateral|borrow|liquidat|loan|leverag|debt|phishing|vulnerab|exploit|news|position|your (?:open |existing |current )?LP|no (?:open |active )?LP|guarantee|risk.free|\bsafe\b|抵押|借贷|健康度|清算|漏洞|钓鱼|持仓|无风险|绝对安全|稳赚/i.test(commentary)
      && !/\b(?:choose|pick|prefer|recommend|switch|rebalance|enter|buy|sell|move funds)\b|选择|推荐|换仓|买入|卖出/i.test(commentary)
      && (gate==='clear'||!/\b(?:you|your|should|deposit|invest|open|add|fund|deploy|provide)\b|建议|应该|您|你|开仓|建仓|投入|增加流动性/i.test(commentary));
  if(current&&r.followUp==='why'){
    if(useful)return commentary;
    if(r.choice.goal==='fees')return t('That band had the higher estimated daily fees at the last check. A move beyond either boundary would stop those fees.',
      '该区间在最新测算中的每日预计手续费更高，但价格超出任一边界就会停止赚取手续费。');
    return t('The wider band leaves more room for a price swing before fees stop. The trade-off is less liquidity near the current price for the same deposit.',
      '较宽的区间能容纳更大的价格波动，减少手续费中断的机会。代价是相同本金在现价附近提供的流动性较少。');
  }
  if(current&&r.followUp==='fees')return dailyComparison(r,zh);
  if(current&&r.followUp==='amount'&&r.scenarios.length===2){
    const worst=r.scenarios.map(s=>'±'+s.width+'% '+money(-s.downside)).join(zh?'，':' and ');
    return dailyComparison(r,zh)+'\n\n'+t('In the ±15% price test, the worst shortfalls versus holding before fees were ',
      '在价格涨跌 15% 的测试中，未计手续费时，相比持币的最大差额分别为 ')+worst+(zh?'。':'.')+
      (gate==='clear'?'':t(' This is a simulation. Wait before adding liquidity.',' 这仅是模拟，请暂缓增加流动性。'));
  }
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
    if(!r.compare&&gate==='debt')lines.push(t('Wait before adding liquidity. ','暂缓增加流动性。')+loanWarning(r.loanWarning,zh));
    else if(!r.compare&&gate!=='clear')lines.push(t('Market comparison only. Wait for a fresh account check before adding liquidity.',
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
    if(useful&&!keep)lines.push('',commentary);
  }else{
    lines.push(t('I couldn’t verify a current ','无法核实最新的 ')+r.pair+
      (r.chain?' ('+r.chain+')':'')+t(' pool price. I can’t calculate reliable bounds yet.',' 资金池价格，暂时无法可靠计算上下限。'));
    if(!r.compare&&gate==='debt'&&!r.followUp)lines.push(loanWarning(r.loanWarning,zh));
  }
  if(!r.positionsVerified||r.position&&!held){
    lines.push(t('Your current LP positions are unverified.','当前 LP 持仓尚未核实。'));
    if(lastPositionCheck)lines.push(t('Last verified LP count · ','上次核实 LP 数量 · ')+lastPositionCheck.open+' · '+stamp(lastPositionCheck.at));
  }
  return lines.join('\n');
}
