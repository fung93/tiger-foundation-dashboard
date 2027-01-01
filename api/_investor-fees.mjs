// Collect events in LP Book are already net of withdrawn principal. Closed
// position income, unclaimed fees and the recent chat examples are different
// measures. Never add those, or the overlapping calendar archive, here.
import {mytDate,tradingReceipts} from '../earnings-core.mjs';
import {MAIN_WALLET,VAULT_WALLET,FORMER_VAULT} from '../vault-config.mjs';

const pairPattern=/\b([a-z][a-z0-9.]{1,15})\s*[/／]\s*([a-z][a-z0-9]{1,15})\b/i;
const poolOf=q=>{
  const m=q.match(pairPattern)||q.match(/\b(uni|usdc|usdt|usdbc|dai)\s*[:–—\s-]\s*(uni|usdc|usdt|usdbc|dai)\b/i);
  return m&&m.slice(1).map(x=>x.toUpperCase()).sort();
};

// A request about money already received takes precedence over any previous
// simulated deposit, even if the same tokens or a price range are mentioned.
export function isCollectionQuestion(q){
  if(/\b(?:gas|network fees?|fees? (?:i )?paid(?! out)|(?:would|could) (?:i|we) have|if i had)\b|矿工费|假如/i.test(q))return false;
  const fees=/\bfees?\b|手续费/i.test(q);
  if(!fees&&/\b(?:rewards?|incentives?|airdrops?|dividends?)\b|奖励|空投/i.test(q))return false;
  const received=/\b(?:collected|claimed|received|harvested|cashed out|realized|paid out|collections?)\b|(?:did|have) (?:i|we) (?:actually )?(?:collect|claim|receive|harvest)\b|领取了|已领|收了|已收|收取了/i.test(q);
  if(received)return fees||/\b(?:lp|pools?)\b|流动性池/i.test(q)||!!poolOf(q);
  return fees&&/\b(?:earned|made|did (?:i|we) earn|so far|to date)\b|累计|赚了/i.test(q)&&
    !/\b(?:estimated?|pending|unclaimed|apr|forecast|projected)\b|待领|未领|预计/i.test(q);
}

// Shared Malaysian calendar boundaries. End dates are inclusive.
export function calendarWindow(question,now){
  const today=mytDate(now/1000),dates=question.match(/\b\d{4}-\d\d-\d\d\b/g);
  if(dates){
    if(dates.some(d=>!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d))return {invalid:true};
    return {from:dates[0],through:dates[1]||(/\bsince\b|自从/i.test(question)?today:dates[0])};
  }
  if(/\byesterday\b|昨天/i.test(question)){
    const day=mytDate(now/1000-86400);
    return {from:day,through:day};
  }
  const period=question.match(/(this|last) (week|month)|(?:last|past) (\d{1,3}) days|本月|上月|本周|上周/i);
  if(!period)return /\btoday\b|今天/i.test(question)?{from:today,through:today}:null;
  const end=new Date(today+'T00:00:00Z'),start=new Date(end);
  const previous=/last|上月|上周/i.test(period[0]);
  if(period[3]){
    const count=Number(period[3]);
    if(count<1||count>366)return {invalid:true};
    start.setUTCDate(start.getUTCDate()-count+1);
  }else if(/week|周/i.test(period[0])){
    start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7-(previous?7:0));
    if(previous)end.setTime(+start+6*86400000);
  }else{
    start.setUTCDate(1);
    if(previous){end.setTime(+start-86400000);start.setUTCMonth(start.getUTCMonth()-1);}
  }
  return {from:start.toISOString().slice(0,10),through:end.toISOString().slice(0,10)};
}

export function feeRequest(question,previous,now=Date.now()){
  const q=question.trim(),prior=previous?.forgotten?null:previous;
  const pair=poolOf(q),all=/\b(?:all|every|across) (?:my )?(?:pools?|lps?|positions?)\b|所有池/i.test(q);
  const follow=prior?.feeScope&&/^(?:(?:and|what about|how about|for|just|only|那)[, ]*)?(?:today|yesterday|(?:this|last) (?:week|month)|(?:last|past) \d+ days|in (?:tokens?|usd|dollars?)|on (?:base|katana|robinhood)|all time|all pools|今天|昨天|本月|上月|上周|本周)(?:呢)?[?.!？\s]*$/i.test(q);
  const ref=prior?.feeScope||(prior?.rangeScope?.quote?{pair:['UNI',prior.rangeScope.quote].sort(),
    chain:prior.rangeScope.chain,fee:prior.rangeScope.fee}:null);
  if(!follow&&!isCollectionQuestion(q)&&!(ref&&/^(?:and )?how much (?:did i collect|have i (?:actually )?(?:collected|claimed))[?!. ]*$/i.test(q)))return null;
  const window=calendarWindow(q,now);
  // Let the model translate free-form periods to dates with read_dashboard.
  // Never silently substitute the entire history for a narrower time span.
  if(!window&&/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may(?! (?:i|we|you))|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|since|20\d\d|(?:this|last|past) (?:\d+ )?(?:days?|weeks?|months?|years?|quarter))\b|\d+月/i.test(q))return null;
  const id=q.match(/#(\d{1,20})\b/)?.[1];
  const chain=q.match(/\b(base|bnb|bsc|katana|robinhood|arc|ethereum|arbitrum|polygon|optimism|solana)\b/i)?.[1].toLowerCase().replace(/^bsc$/,'bnb');
  const tier=q.match(/\b(0\.\d+|1(?:\.0+)?)\s*%/);
  const wallet=/\b(?:old|previous|former) (?:tiger )?(?:vault|wallet)\b/i.test(q)?'former':
    /\b(?:new|replacement|current) (?:tiger )?(?:vault|wallet)\b/i.test(q)?'new':
    /\bmain wallet\b/i.test(q)?'main':/\b(?:tiger )?vault\b/i.test(q)?'vault':undefined;
  const status=/\bclosed (?:lps?|positions?)\b/i.test(q)?'closed':/\b(?:open|active|current) (?:lps?|positions?)\b/i.test(q)?'open':undefined;
  // Carry only the identity on an implicit reference. A named pair starts
  // a new query across its tracked history, including both Vault owners.
  const inherited=pair||id||all||chain&&!follow&&chain!==ref?.chain?null:ref;
  return {pair:pair||inherited?.pair,chain:chain||inherited?.chain,
    fee:tier?Math.round(Number(tier[1])*10000):inherited?.fee,id:id||inherited?.id,
    wallet:wallet||inherited?.wallet,status:status||inherited?.status,
    window:window||(follow&&!/all time/i.test(q)?inherited?.window:null)};
}

const wallets={former:[FORMER_VAULT],new:[VAULT_WALLET],main:[MAIN_WALLET],vault:[VAULT_WALLET,FORMER_VAULT]};
const validSymbol=s=>typeof s==='string'&&/^[a-z][a-z0-9.]{0,15}$/i.test(s);
const stamp=ts=>new Date((ts+28800)*1000).toISOString().slice(0,16).replace('T',' ')+' MYT';
export function collectedFees(book,scope,now){
  const run=book?.runs?.at(-1),window=scope.window;
  const missing={available:false,reason:'unverified LP Book'};
  if(book?.version!==9||!book.positions||!Number.isSafeInteger(run?.ts)||run.ts<=0||run.ts>now/1000+30)return missing;
  if(window&&(window.invalid||window.from>window.through||window.through>mytDate(run.ts)))return {available:false,reason:'dates outside verified history'};
  const positions=Object.values(book.positions).filter(p=>
    (!scope.pair||[p.s0,p.s1].map(s=>s?.toUpperCase()).sort().join('/')===scope.pair.join('/'))&&
    (!scope.chain||scope.chain===p.chain)&&(scope.fee==null||scope.fee===p.fee)&&
    (!scope.id||scope.id===String(p.id))&&(!scope.status||p.status===scope.status)&&
    (!scope.wallet||wallets[scope.wallet].includes(p.wallet?.toLowerCase())));
  if(!positions.length)return {available:false,reason:'no matching tracked LP'};
  const chains=[...new Set(positions.map(p=>p.chain))];
  for(const c of chains){
    if(!['base','katana','robinhood'].includes(c)||run.behind?.[c]!==0||
      Object.keys(run.errors||{}).some(k=>k.toLowerCase().split(' ')[0]===c))return missing;
    const start=book.started?.chains?.[c]?.ts||book.started?.ts;
    if(window&&(!start||window.from<mytDate(start)))return {available:false,reason:'dates outside verified history'};
  }
  const amounts=new Map(),pairs=new Set();
  let cents=0,count=0,last=0;
  for(const p of positions){
    if(!validSymbol(p.s0)||!validSymbol(p.s1))return missing;
    pairs.add([p.s0,p.s1].sort().join('/'));
    const rows=tradingReceipts(p);
    if(!Array.isArray(rows))return missing;
    for(const r of rows){
      if(!Number.isSafeInteger(r?.ts)||r.ts<=0||r.ts>run.ts+30)return missing;
      if(window&&(mytDate(r.ts)<window.from||mytDate(r.ts)>window.through))continue;
      if(!Number.isFinite(r.usd)||r.usd<0)return {available:false,reason:'unpriced fee receipt'};
      cents+=Math.round(r.usd*100);
      count++;
      last=Math.max(last,r.ts);
      for(const [key,n] of Object.entries(r.tokens||{})){
        const symbol=key.split('@')[0];
        if(![p.s0,p.s1].includes(symbol)||!Number.isFinite(n)||n<0)return missing;
        amounts.set(symbol,(amounts.get(symbol)||0)+n);
      }
    }
  }
  return {available:true,asOf:stamp(run.ts),window,chains,pairs:[...pairs].slice(0,12),receipts:count,
    collectedUsd:cents/100,amounts:Object.fromEntries([...amounts].map(([s,n])=>[s,Number(n.toPrecision(12))])),
    lastCollection:last?stamp(last):null};
}

// Keep the model's wording for grounded answers. A simple request for the
// total must not return a made-up dollar figure or restart the entry advice.
export function checkedFeeAnswer(question,fees,answer,zh){
  if(!fees?.available){
    if(fees?.reason==='no matching tracked LP')return zh?'LP 账本里找不到匹配的仓位，无法核实已领取的手续费。':'I couldn’t find a matching position in LP Book to verify those fees.';
    if(fees?.reason==='dates outside verified history')return zh?'LP 账本还无法核实这段时间的手续费。':'LP Book doesn’t cover the full period you asked about.';
    return zh?'我无法从 LP 账本核实已领取的手续费总额。':'I couldn’t verify the total from the fee receipts in LP Book.';
  }
  const total=fees.collectedUsd.toFixed(2);
  const dollars=answer.replaceAll(',','').match(/(?:\$|USD\s*)\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:USD\b|美元)/i);
  const other=/\b(?:when|why|how many|how often|in tokens|per (?:day|position)|pending|unclaimed|compare|which|breakdown|break down)\b|几笔|何时|哪天|为什么|待领|未领|明细/i.test(question);
  const irrelevant=/\b(?:straddles?|below spot|above spot|entry range|health factor)\b|建仓区间|单边存入/i.test(answer);
  if(!irrelevant&&(other||Number(dollars?.[0].match(/[\d.]+/)?.[0])===fees.collectedUsd))return answer;
  const pool=fees.pairs.length===1?fees.pairs[0]:'LP Book';
  const tokens=Object.entries(fees.amounts).map(([s,n])=>Number(n.toFixed(6))+' '+s).join(' + ');
  const period=fees.window?fees.window.from+' – '+fees.window.through:fees.asOf;
  const chains=fees.chains.map(c=>c[0].toUpperCase()+c.slice(1)).join(', ');
  return zh?'按领取时的价值计算，你在 '+chains+' 的 '+pool+' 共领取了 $'+total+' 手续费（'+fees.receipts+' 笔，'+period+'）'+(tokens?'，合计 '+tokens:'')+'。':
    'You collected $'+total+' in '+pool+' fees on '+chains+' across '+fees.receipts+' collection'+(fees.receipts===1?'':'s')+
    (tokens?' ('+tokens+'), valued when collected':'')+'. '+(fees.window?'Period ':'LP Book through ')+period+'.';
}
