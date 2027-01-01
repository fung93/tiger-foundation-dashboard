// A funding constraint is different from the currency used for an estimate.
// Work in quote tokens per UNI even if UNI is token1 on this chain.
import {uniEstimate,uniDefaultInput} from '../uni-core.mjs';
import {snapRange} from '../strategy-core.mjs';
import {PAPER_USD} from './_agent-opportunities.mjs';

const stable=/\b(USDC|USDT|USDbC|DAI)\b/i;
const single=/\b(?:(?:single|one|1)[ -]?side[d]?|single[ -]?token|without (?:a )?swap|no swap)\b|单边|单币|不换币/i;
const explicitBounds=/(?:^|[^\d.])\$?(\d+(?:\.\d+)?)\s*(?:to|[-–—]|至|到)\s*\$?(\d+(?:\.\d+)?)(?![\d%]|\.\d)/i;
function funding(q){
  // The pair name alone never tells us which asset the owner has.
  const assets=q.replace(/\b(?:uni\s*[/／-]\s*(?:usdc|usdt|usdbc|dai)|(?:usdc|usdt|usdbc|dai)\s*[/／-]\s*uni)\b/ig,'pool');
  const only=assets.match(/(?:\b(?:only|just|full|all|100%|single[ -]?sided?|one[ -]?sided?|solely|entirely)\s+(?:have |in |with |using )?(?:\d+(?:\.\d+)?\s*)?|只有|只用|单边|全是)\s*(uni|usdc|usdt|usdbc|dai|stablecoin)\b|\b(uni|usdc|usdt|usdbc|dai)[ -]?(?:only|single[ -]?sided?|单边)/i);
  const asset=only?.[1]||only?.[2];
  if(asset)return /^uni$/i.test(asset)?'uni':'stable';
  const absent=assets.match(/(?:\b(?:no|without|(?:don't|do not|dont|don't currently) (?:have|own|hold))\s+(?:any )?|没有)\s*(uni|usdc|usdt|usdbc|dai)\b/i);
  if(absent)return /^uni$/i.test(absent[1])?'stable':'uni';
  if(single.test(assets)){
    if(stable.test(assets)||/stablecoin|稳定币/i.test(assets))return 'stable';
    if(/\buni\b/i.test(assets))return 'uni';
  }
}

export function entryRequest(question,{prior,quote,chain,fee,capital}){
  const q=question.replaceAll('’',"'");
  const reply=prior?.side==='unspecified'&&q.match(/^(uni|usdc|usdt|usdbc|dai)[.!]?$/i);
  const side=reply?(/^uni$/i.test(reply[1])?'uni':'stable'):funding(q);
  const pool=/\b(?:lp|liquidity|uniswap|range|pool|mint)\b|区间|流动性/i.test(q);
  const deposit=/\b(?:deposit|start|provide|add|fund|enter|use)\b|存入|建仓/i.test(q);
  const relevant=pool||deposit||single.test(q)||quote||reply;
  // An unrelated balance, price or investment question ends this scope.
  if(/\b(?:vault|wallet balance|uni hub|morpho|loan|avkat|debt|btc|eth|weth|stock|etf|dividend|yesterday|news|closed|sold|earned)\b|金库|借贷|昨天/i.test(q)||
    /\b(?:both (?:coins|tokens|assets|uni|usdc|usdt)|have both|two[ -]?sided|balanced|allow (?:a )?swap|can swap|willing to swap|my (?:current |existing )?range)\b|双边|允许换币/i.test(q))return;
  if(!quote&&/\w+\s*[/／]\s*\w+/.test(q)||/\b(?:profit|p&l|history|my holdings|what did|my balance|apy on|gold|stocks|shares)\b/i.test(q))return;
  const token=quote||q.match(stable)?.[1].toUpperCase()||prior?.quote;
  if(!token||!prior&&!quote&&!/\buni\b/i.test(q))return;
  if(!side&&!prior?.side&&!single.test(q))return;
  if(!relevant&&!prior?.side)return;
  const capitalChange=/\b(?:amount|deposit|invest|capital|use|put|budget)\b|本金|投入/i.test(q);
  const requested=q.match(explicitBounds)||q.match(/\bbetween\s+\$?(\d+(?:\.\d+)?)\s+and\s+\$?(\d+(?:\.\d+)?)/i);
  const wait=/\b(?:wait|hike|climb|reach|hit)\b|等到|需要等|涨到/i.test(q);
  const fees=/\b(?:fees?|earn|apr|income|yield)\b|手续费|收益/i.test(q);
  const price=/\b(?:price|spot|trading at|now is|currently at|upper|lower|limit|boundary)\b|价格|现价/i.test(q);
  const requirement=/\b(?:need|require|have|lack|must|cant|can't|cannot|wrong|sure|correct|mean|impossible)\b|需要|没有|不对/i.test(q);
  const why=/^(?:why|explain|what if (?:it|the price)|为什么)/i.test(q);
  // A prior payment asset constrains an entry calculation only. Mentioning
  // the same pool, or asking about its performance, is not a continuation.
  if(prior?.side&&!side&&!single.test(q)){
    if(/\b(?:unclaimed|pending|collected|claimed|paid|historical|received|made|accrued)\b|待领|未领|已领|收了/i.test(q))return;
    const projection=fees&&(/\b(?:will|would|could|can|expect|estimated?|projected?|start earning)\b|能赚|预估|预计/i.test(q)||
      /^(?:and |what about |how about |how much in )?(?:daily )?(?:fees?|apr|income|yield)[?.!\s]*$|^(?:那)?手续费呢[？?]?$/i.test(q));
    const entryPrice=price&&(wait||/\d|upper|lower|limit|boundary|what if|上限|下限|如果/i.test(q));
    const clarify=/\b(?:need|require|lack|must|can't|cannot|don't have|do not have|have to)\b|需要|没有/i.test(q)&&
      /\b(?:uni|usdc|usdt|that|it|both|tokens?|lp)\b|需要/i.test(q);
    if(!requested&&!wait&&!projection&&!entryPrice&&!clarify&&!deposit&&!capitalChange&&capital===null&&
       !/^(?:why(?: (?:not|that|so|this))?|为什么)[?？.!\s]*$/i.test(q))return;
  }
  if(!relevant&&!requested&&!wait&&!fees&&!price&&!why&&!side&&capital===null&&
    !(requirement&&/\b(?:uni|usdc|usdt|that|it)\b|需要/i.test(q))&&!capitalChange)return;
  const same=prior?.quote===token&&(!chain||chain===prior.chain);
  if(!same&&prior?.side&&!side&&!single.test(q))return;
  const mode=side||(same&&prior.side)||'unspecified';
  const bounds=requested?[Number(requested[1]),Number(requested[2])]:undefined;
  const limit=wait&&!bounds?q.match(/(?:to|until|at|hits?|reaches|reach|above|below|涨到|等到|跌到)\s*\$?(\d+(?:\.\d+)?)(?![\d%]|\.\d)/i):null;
  const scenario=q.match(/(?:\b(?:price|spot)(?: now)?(?: is)?(?: about| around)?|现价(?:是)?)\s*\$?(\d+(?:\.\d+)?)(?![\d%]|\.\d)/i);
  // Remove quoted prices first. A dollar sign on an edge is not a budget.
  const budget=requested?q.replace(requested[0],' ').match(/\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:usdc?\b|美元)/i):null;
  const amount=budget?Number(budget[1]||budget[2]):capital!==null&&(!price&&!wait||capitalChange)&&!requested?capital:null;
  const quantities=/\b(?:how much|how many|which tokens|what (?:do|would) i need)\b|多少|几枚/i.test(q);
  const intent=requested?(quantities?'quantities':'check'):fees?'fees':wait?'wait':why?'why':price?'price':
    prior?.side&&requirement?'clarify':amount!==null?'amount':'entry';
  return {quote:token,chain:chain||(same?prior.chain:undefined),fee:fee??(same?prior.fee:null),
    capital:amount??(same?prior.capital:PAPER_USD),goal:'entry',compare:false,side:mode,
    intent,bounds,asksToken:/\b(?:need|require|must)\b|需要/i.test(q),scenario:scenario?Number(scenario[1]):undefined,
    limit:limit?Number(limit[1]):same&&mode===prior.side&&['price','clarify','wait'].includes(intent)?prior.limit:undefined};
}

const fmt=x=>String(Number(x.toPrecision(7)));
const pct=x=>(100*x).toFixed(1)+'%';
const show=n=>n.toLocaleString('en-US',{maximumFractionDigits:6});
export function entryQuote(pool,target,options){
  const {side,capital,bounds}=target;
  if(side==='unspecified')return {side};
  const stableOnly=side==='stable',amount=stableOnly?capital:capital/pool.price;
  const input={...uniDefaultInput(pool,side),amount};
  const calc=uniEstimate(pool,input,options);
  // Do not infer single-sided eligibility from rounded display prices. Verify
  // both the on-chain ticks and the actual token amounts after rounding.
  if(calc.error||calc.inRange||calc.feesPerDay!==0||
     (stableOnly?calc.deposit.uni!==0||!(calc.deposit.stable>0)||calc.range.upperPrice>pool.price:
       calc.deposit.stable!==0||!(calc.deposit.uni>0)||calc.range.lowerPrice<pool.price))return null;
  const {lowerPrice:lower,upperPrice:upper,tickLower,tickUpper}=calc.range;
  const entry={side,lower,upper,tickLower,tickUpper,deposit:calc.deposit,daily:0,apr:0,
    activeDaily:calc.activeFeesPerDay,activeApr:calc.activeApr};
  if(target.limit>0&&(stableOnly?target.limit>pool.price:target.limit<pool.price)){
    const proposed=stableOnly?snapRange(lower,target.limit,pool):snapRange(target.limit,upper,pool);
    entry.roundedLimit=stableOnly?proposed.upperPrice:proposed.lowerPrice;
  }
  if(bounds){
    const test=uniEstimate(pool,{...input,lowerPrice:bounds[0],upperPrice:bounds[1]},options);
    if(test.error)entry.invalid=true;
    else entry.test={lower:test.range.lowerPrice,upper:test.range.upperPrice,deposit:test.deposit,
      fits:(stableOnly?test.deposit.uni:test.deposit.stable)===0,inRange:test.inRange};
  }
  return entry;
}

// A free-form response cannot override the token amounts. Handle the
// distinction between placing a position, waiting and earning explicitly.
export function entryAnswer(r,current,gate,zh,commentary){
  const t=(en,cn)=>zh?cn:en;
  const {quote,side,entry:e,intent,limit}=r;
  const stableOnly=side==='stable',asset=stableOnly?quote:'UNI',other=stableOnly?'UNI':quote;
  if(side==='unspecified')return t('Which token do you have for the deposit, UNI or '+quote+'?',
    '你准备用哪种代币建仓，UNI 还是 '+quote+'？');
  const rule=stableOnly?t('For '+quote+' only, the entire range must sit below spot.',
    '只存 '+quote+'，区间上限要设在现价下方。'):t('For UNI only, the entire range must sit above spot.',
    '只存 UNI，区间下限要设在现价上方。');
  const both=t('A range that straddles the price requires both UNI and '+quote+'.',
    '现价在区间内时需要 UNI 和 '+quote+' 两种代币。');
  if(!current||!e)return rule+' '+both+' '+t('I couldn’t verify the pool price, so I can’t give a current entry range.',
    '暂时无法核实池价，不能给出当前可用的具体区间。');
  const spot=fmt(r.spot),unit=quote+t(' per UNI',' / UNI');
  const bounds=fmt(e.lower)+'–'+fmt(e.upper);
  const pool=(r.chain==='bnb'?'BNB Chain':'Base')+' '+r.feePct+'%';
  const example=t('For '+pool+', I’d model '+bounds+' '+unit+'. At '+spot+', the entire deposit is '+asset+'. You need zero '+other+' upfront.',
    pool+' 的池价为 '+spot+'，区间 '+bounds+' '+unit+' 可以只存 '+asset+'，无需 '+other+'。');
  const trigger=stableOnly?t('falls below ','跌破 '):t('rises above ','涨过 ');
  const edge=fmt(stableOnly?e.upper:e.lower),exit=fmt(stableOnly?e.lower:e.upper);
  const waiting=t('You earn $0 in swap fees until UNI '+trigger+edge+' and trades occur inside the range.',
    '初始手续费为 $0。UNI '+trigger+edge+' 进入区间且发生交易后，才有手续费。');
  const lines=[];
  const beyond=Number.isFinite(e.roundedLimit)&&(stableOnly?e.roundedLimit>r.spot:e.roundedLimit<r.spot);
  if(intent==='wait'){
    if(beyond&&r.scenario>0&&stableOnly&&limit>r.scenario){
      return t('No, you don’t need a rally to open a '+quote+'-only LP. At '+fmt(r.scenario)+', a ceiling of '+fmt(limit)+' is too high. The pool currently allows '+bounds+' with '+quote+' alone. You’re waiting for a dip below '+edge+' to start earning swap fees.',
        '不用等上涨才能单边存入 '+quote+'。在 '+fmt(r.scenario)+' 时，上限 '+fmt(limit)+' 太高。当前只用 '+quote+' 可以设置 '+bounds+'。价格跌破 '+edge+' 进入区间后，有交易才有手续费。');
    }
    if(beyond){
      lines.push(stableOnly?t('Only if you keep '+fmt(limit)+' as the upper limit. LP Guide rounds it to '+fmt(e.roundedLimit)+'. UNI would have to reach that price for a '+quote+'-only deposit in that range.',
        '如果坚持上限 '+fmt(limit)+'，是的。UNI 必须涨到实际区间上限 '+fmt(e.roundedLimit)+' 才能只存 '+quote+'。'):
        t('Yes, if you keep '+fmt(limit)+' as the lower limit. UNI would have to fall to the rounded lower price of '+fmt(e.roundedLimit)+' first.',
        '如果坚持下限 '+fmt(limit)+'，是的。UNI 必须先跌到实际区间下限 '+fmt(e.roundedLimit)+'。'));
    }
    lines.push(t('At the current price of '+spot+', '+bounds+' already works with '+asset+' alone.',
      '按现价 '+spot+'，区间 '+bounds+' 只需 '+asset+'。'));
  }else if(e.test){
    const b=e.test;
    const amount=show(b.deposit.uni)+' UNI + '+show(b.deposit.stable)+' '+quote;
    lines.push((intent==='quantities'?'':b.fits?t('Yes. ','可以。'):t('No. ','不可以。'))+
      t('At '+spot+', the pool rounds that range to '+fmt(b.lower)+'–'+fmt(b.upper)+'. For $'+show(r.capital)+' it requires '+amount+'.',
        '现价 '+spot+'，区间按池子刻度调整为 '+fmt(b.lower)+'–'+fmt(b.upper)+'。按 $'+show(r.capital)+' 测算，需要 '+amount+'。'));
    if(!b.fits)lines.push(example,waiting);
    else lines.push(t('It earns no swap fees until the price enters the range.','进入区间前没有手续费。'));
  }else if(e.invalid){
    return t('I couldn’t verify those bounds. Check that the lower price is positive and below the upper price.',
      '无法核实该区间。请确认下限大于零且小于上限。')+' '+rule;
  }else if(intent==='fees'){
    lines.push(t('The '+asset+'-only range '+bounds+' starts at $0 in fees and 0% fee APR.',
      '单边 '+asset+' 区间 '+bounds+' 的初始手续费为 $0，手续费年化为 0%。'));
    lines.push(Number.isFinite(e.activeApr)&&Number.isFinite(e.activeDaily)?
      t('While active, the estimate on $'+show(r.capital)+' is $'+e.activeDaily.toFixed(2)+' per day ('+pct(e.activeApr)+' annualized before costs). Time outside the range earns nothing.',
        '在区间内时，按 $'+show(r.capital)+' 预计每日手续费为 $'+e.activeDaily.toFixed(2)+'，扣除成本前年化 '+pct(e.activeApr)+'。区间外不产生手续费。'):
      t('I can’t estimate fees after entry without verified fee history.','没有经过核实的手续费记录，无法估算入区间后的手续费。'));
  }else if(intent==='price'){
    const ref=r.scenario>0?fmt(r.scenario):spot;
    const condition=stableOnly?t('below ','低于 '):t('above ','高于 ');
    if(beyond&&stableOnly&&limit>Number(ref)){
      return t('With UNI at '+ref+', '+fmt(limit)+' is too high for your upper limit. The latest pool quote I checked is '+spot+', so '+edge+' is the nearest ceiling that keeps your deposit entirely in '+quote+'.',
        '在 '+ref+' 时，'+fmt(limit)+' 仍高于市价。单边存入 '+quote+' 的上限要低于 '+ref+'。核实的池价是 '+spot+'，最近可用的上限是 '+edge+'。');
    }
    lines.push(t('If UNI is at '+ref+', the whole range needs to be '+condition+ref+' for a '+asset+'-only deposit.',
      '如果 UNI 为 '+ref+'，只存 '+asset+' 时整个区间应'+condition+ref+'。')+
      (beyond?t(' A limit of '+fmt(limit)+' on the other side won’t work.','另一侧的 '+fmt(limit)+' 不符合要求。'):''),
      example,t('It earns no swap fees while out of range.','区间外没有手续费。'));
  }else if(intent==='clarify'){
    if(r.asksToken)return t('No. For '+bounds+' at '+spot+', you can deposit 100% '+asset+' and zero '+other+'. You’d need both tokens only if you wanted to start inside the range and earn fees from the next eligible swap.',
      '区间 '+bounds+' 不需要 '+other+'。按现价 '+spot+'，只存 '+asset+' 就行。跨过现价的区间才需要两种代币。'+waiting);
    if(beyond)return t('Then I’d rule out the '+fmt(limit)+' limit. At '+spot+', '+bounds+' works with just '+asset+'. You won’t have to buy '+other+' first. As the price moves through the range, your '+asset+' will gradually convert into '+other+'.',
      '区间 '+bounds+' 可以只存 '+asset+'。上限 '+fmt(limit)+' 与这个要求冲突。在 '+spot+' 时，跨过现价的区间需要两种代币。'+waiting);
    lines.push(t('You need '+other+' for a range that crosses spot. With only '+asset+', the no-swap option is '+bounds+' at the checked price of '+spot+'.',
      '跨过现价的区间需要 '+other+'。只有 '+asset+' 时，按核实的池价 '+spot+'，可以用 '+bounds+'，无需换币。'),waiting);
  }else if(intent==='amount'){
    lines.push(t('At '+spot+', '+bounds+' takes '+show(stableOnly?e.deposit.stable:e.deposit.uni)+' '+asset+' and zero '+other+'.',
      '按现价 '+spot+'，区间 '+bounds+' 需要 '+show(stableOnly?e.deposit.stable:e.deposit.uni)+' '+asset+'，无需 '+other+'。'),waiting);
  }else{
    lines.push(example,waiting);
    const move=pct(Math.abs((stableOnly?e.lower:e.upper)/r.spot-1));
    lines.push(t('I used the closest valid entry price and allowed about a '+move+
      (stableOnly?' drop':' rise')+'. As UNI crosses the range, your '+asset+' converts into '+other+'. At '+exit+' it’s all '+other+'.',
      '近端取最接近现价的可用刻度，远端留出约 '+move+' 的'+(stableOnly?'下跌':'上涨')+'空间。穿过区间时，'+asset+' 逐渐换成 '+other+'，到 '+exit+' 时全部为 '+other+'。'));
    // Model prose may explain inventory risk, but never sets the terms.
    if(commentary?.length<240&&/exposure|downside|loss|miss.*upside|下跌风险|亏损|错过上涨/i.test(commentary)&&
      !/[\d$%]|swap|fee|earn|range|deposit|need|start|guarantee|without|avoid|no |loan|safe|buy|sell|enter|provide|open|recommend|手续费|建仓|只需|不需要|无需|建议|安全|没有|贷款/i.test(commentary))
      lines.push(commentary);
  }
  if(['entry','amount','check'].includes(intent)){
    if(gate!=='clear')lines.push(gate==='debt'?t('This is a simulation. Review the loan alert before adding liquidity.',
      '这仅是模拟。增加流动性前，请先查看借贷警报。'):t('Check the missing account readings before adding liquidity.',
      '增加流动性前，请先核实缺失的账户读数。'));
    else lines.push(t('Recheck the pool price before depositing.','存入前请重新核实池价。'));
  }
  return lines.join('\n\n');
}
