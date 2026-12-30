// LP prices, tick rounding and income come from the same calculations as
// LP Guide. A current pool price does not certify fees or account coverage.
import {UNI_CHAINS} from './_uni-config.mjs';
import {PAPER_USD,permitted,usable,positionBand,stressEdge} from './_agent-opportunities.mjs';
import {uniEstimate,uniReadingStatus} from '../uni-core.mjs';
import {tickAtPrice,liquidityForCapital} from '../strategy-core.mjs';
import {buildUniFeeHistory} from '../uni-fee-model.mjs';
import {autoFresh} from './_agent-auto-state.mjs';

export function rangeRequest(question){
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
  return {quote,chain:chain==='bsc'?'bnb':chain,fee:fee?Math.round(Number(fee[1])*10000):null,
    capital:amount?Number(amount[1]||amount[2]):PAPER_USD};
}

function matchingQuote(p,view,target,constraints,now){
  const network=UNI_CHAINS[p?.chain],chain=view?.chains?.find(c=>c.key===p?.chain);
  if(!network||!chain?.quoteComplete||!['fresh','partial'].includes(chain.status)||p.retained||
    !['fresh','partial'].includes(p.status)||!Number.isSafeInteger(p.block)||p.block!==chain.block||
    !Number.isSafeInteger(p.at)||p.at!==chain.at||p.at>1e11||p.at<=0||!autoFresh(new Date(p.at*1000).toISOString(),now)||
    !usable(p)||!permitted(p,constraints)||target.chain&&target.chain!==p.chain||target.fee!==null&&target.fee!==p.fee)return false;
  const base=p['token'+p.baseIndex],quote=p['token'+(1-p.baseIndex)];
  const same=(a,b)=>b&&a.symbol===b.symbol&&a.address.toLowerCase()===b.address&&a.decimals===b.decimals;
  return same(base,network.uni)&&same(quote,network.stables.find(t=>t.symbol.toUpperCase()===target.quote))&&
    Math.abs(tickAtPrice(p.price,p)-p.tick)<=1.01&&Math.abs(2*Math.log(p.sqrtPrice)/Math.log(1.0001)-p.tick)<=1.01;
}

export function compareRange({target,views,context,risk,policy,now,book,market}){
  const unknown={pair:'UNI / '+target.quote,chain:target.chain||null,quote:target.quote,
    positionsVerified:!!risk.lpSummary,available:false};
  const constraints=policy.constraints||{};
  if(risk.gate==='policy'||constraints.allowedAnalysisTypes?.length&&!constraints.allowedAnalysisTypes.includes('lp'))
    return {...unknown,restricted:true};
  if(!(target.capital>0&&target.capital<=1e9))return {...unknown,invalidAmount:true};
  const candidates=[];
  for(const view of views)for(const p of view?.pools||[]){
    if(!matchingQuote(p,view,target,constraints,now))continue;
    const held=risk.lpSummary&&context.tracking?.positions?.find(x=>x.chain===p.chain&&x.pool?.toLowerCase()===p.pool.toLowerCase());
    const full=p.status==='fresh'&&!p.tradingRetained&&!p.feeHistoryRetained&&
      p.feeWindow?.toTs===p.at&&p.tradingWindow?.toTs===p.at&&uniReadingStatus(p,{now:now/1000}).ready;
    candidates.push({p,held,full});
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
    capital:target.capital,position:held?positionBand(held,now):null,matchingPool:!!held,scenarios};
}

const price=n=>Number(n.toPrecision(6)).toString();
const money=n=>(n<0?'−':'')+'$'+Math.abs(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const stamp=ms=>new Date(ms+28800000).toISOString().slice(0,16).replace('T',' ')+' MYT';

// The model explains trade-offs. Render every quoted number from the
// calculator, including on a model response that ignores the question.
export function rangeAnswer(evidence,commentary,zh,now){
  const {range:r,gate,lastPositionCheck}=evidence;
  const t=(en,cn)=>zh?cn:en;
  const lines=[];
  if(r.restricted)return t('Your investment limits exclude this LP comparison.','您的投资限制不允许比较这个 LP。');
  if(r.invalidAmount)return t('Enter a positive simulation amount of up to $1 billion.','请输入不超过十亿美元的正数模拟金额。');
  const current=r.available&&autoFresh(new Date(r.at).toISOString(),now);
  const position=r.position&&autoFresh(new Date(r.position.at).toISOString(),now)?r.position:null;
  if(current){
    const chain=r.chain==='bnb'?'BNB Chain':'Base';
    lines.push(r.pair+' · '+chain+' · '+r.feePct+'% · '+stamp(r.at),
      t('Spot ','现价 ')+price(r.spot)+' '+r.quote+t(' per UNI',' / UNI'));
    if(position){
      lines.push(t('Your range ','您的区间 ')+price(position.lower)+' – '+price(position.upper)+
        (position.inRange===true?t(' · in range',' · 区间内'):position.inRange===false?t(' · out of range',' · 区间外'):''));
      const up=position.toUpperPct,down=-position.toLowerPct;
      if(position.inRange&&up>0&&down>0){
        const move=Math.min(up,down).toFixed(1)+'%';
        lines.push(zh?'价格'+(up<down?'上涨':'下跌')+move+' 将触及'+(up<down?'上':'下')+'限。':
          'A '+move+(up<down?' rise reaches your upper':' fall reaches your lower')+' limit.');
      }
    }
    const fee=r.scenarios.every(x=>Number.isFinite(x.daily));
    lines.push('',t('Simulation per ','模拟本金 ')+money(r.capital)+t(' before costs','，未扣费用'));
    for(const row of r.scenarios){
      lines.push((row.width===20?t('Wider ','宽区间 '):t('Narrower ','窄区间 '))+'±'+row.width+'% · '+
        price(row.lower)+' – '+price(row.upper)+' '+r.quote+
        (fee?' · ~'+money(row.daily)+t('/day in range',' / 天（区间内）'):''));
    }
    if(position&&position.inRange&&r.scenarios[0].width===20){
      const wide=r.scenarios[0];
      if(position.lower<wide.lower&&position.upper<wide.upper)
        lines.push(t('Compared with your range, even the wider band allows a bigger rise but a smaller fall.',
          '相比您的现有区间，即使是宽区间也只能承受较小的下跌，但可以容纳更大的上涨。'));
      if(position.lower>wide.lower&&position.upper>wide.upper)
        lines.push(t('Compared with your range, even the wider band allows a bigger fall but a smaller rise.',
          '相比您的现有区间，即使是宽区间也只能承受较小的上涨，但可以容纳更大的下跌。'));
    }
    if(!fee)lines.push(t('Fee history is incomplete, so daily earnings are unknown.','手续费历史不完整，暂无日收益估算。'));
    const [wide,narrow]=r.scenarios;
    if(narrow&&wide.downside<0&&narrow.downside<0){
      lines.push(t('I tested a 15% rise and a 15% fall. In the worse case for each band, the wider one trailed holding by ',
        '分别模拟上涨和下跌 15%，取较差结果。与持有同样的代币相比，宽区间落后 ')+money(-wide.downside)+
        t(' and the narrower one by ','，窄区间落后 ')+money(-narrow.downside)+t(' before fees.','，未计手续费。'));
    }
    lines.push('');
  }else lines.push(t('I couldn’t verify a current ','无法核实最新的 ')+r.pair+
    (r.chain?' ('+r.chain+')':'')+t(' pool price. I can’t calculate reliable bounds yet.',' 资金池价格，暂时无法可靠计算上下限。'));
  if(!r.positionsVerified||r.position&&!position){
    lines.push(t('Your current LP positions are unverified.','当前 LP 持仓尚未核实。'));
    if(lastPositionCheck)lines.push(t('Last verified LP count · ','上次核实 LP 数量 · ')+lastPositionCheck.open+' · '+stamp(lastPositionCheck.at));
  }
  if(gate==='debt')lines.push(t('Market comparison only. A loan crossed a risk limit in the account check or stress test. See Risk.',
    '仅为市场模拟。借贷在账户检查或压力测试中触及风险限制，请查看风险页。'));
  if(!current)return lines.join('\n');
  if(gate!=='clear'&&gate!=='debt')lines.push(t('Market comparison only. Account checks are incomplete.','仅为市场模拟。账户检查尚未完成。'));
  // Reject off-topic credit targets, invented numbers, news and unsupported
  // ownership claims. These are never valid explanations of the comparison.
  const useful=commentary&&/range|band|fee|volatilit|price|liquidity|区间|范围|手续费|价格|波动|流动性/i.test(commentary)
    && !/[0-9$%]|health|collateral|borrow|liquidat|loan|leverag|debt|phishing|vulnerab|exploit|news|position|your (?:open |existing |current )?LP|no (?:open |active )?LP|guarantee|risk.free|(?:is|are|entirely|definitely|completely) safe\b|抵押|借贷|健康度|清算|漏洞|钓鱼|持仓|无风险|绝对安全|稳赚/i.test(commentary)
    && (gate==='clear'||!/\b(?:you|your|recommend|should|deposit|invest|open)\b|建议|应该|您|你|开仓/i.test(commentary));
  lines.push(useful?commentary:t('The wider band gives the price more room to move but usually earns less per dollar in range. Below the lower limit the deposit is all UNI, above the upper limit it is all ',
    '宽区间能容纳更大价格波动，但每美元手续费收入通常较低。跌破下限时本金全部变为 UNI，涨破上限时全部变为 ')+
    r.quote+t('. Swap fees stop outside either limit. Neither band prevents losses.','。超出区间后停止赚取交易手续费。两种区间都可能亏损。'));
  return lines.join('\n');
}
