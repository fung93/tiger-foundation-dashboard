import {customBounds} from './_investor-range.mjs';
// Prefetch the owner's relevant readings before the first model call. This
// chooses sources only. OpenAI writes the recommendation and explanation.
export function positionFocus(question,previous){
  const normalized=question.replaceAll('’',"'");
  const has=re=>re.test(normalized);
  const sections=[];
  if(has(/\b(?:a?vkat|kat|katana|staking|stake[ds]?|compound(?:ing|ed)?)\b|质押|复利|投票/i))sections.push('kat');
  if(has(/\b(?:tiger\s+vault|vaults?)\b|金库/i)&&(!sections.includes('kat')||has(/tiger|老虎/i)))sections.push('vault');
  if(has(/\b(?:ve)?fables?\b|robinhood|escrow|\blocks?\b|锁仓|解锁/i))sections.push('locks');
  if(has(/\buni\b|uni\s*hub/i))sections.push('uni');
  if(has(/calendar|daily (?:change|earnings|p&l)|收益日历|每日变化/i)||
    has(/yesterday|last (?:week|month|\d+ days)|昨天|上周|上月/i)&&has(/earn|change|gain|loss|fees|p&l|profit|收益|变化|赚/i))sections.push('calendar');
  if(has(/\b(?:katana strategy|lp guide)\b|Katana\s*策略|LP\s*指南/i)||has(customBounds)&&has(/\b(?:uni|lp|pools?|katana)\b|手续费|流动性/i))sections.push('guide');
  if(has(/\b(?:morpho|lending|loans?|debt|borrow\w*|repay\w*|liquidat\w*|collateral|ltv|lltv|hf|health|vbeth|vbwbtc|vbusdc)\b|借贷|贷款|负债|债务|偿还|还款|清算|抵押|健康度/i))sections.push('loans');
  if(has(/\b(?:btc|bitcoin|eth|ethereum|wbtc|weth|usdc|usdt|wallet)\b|比特币|以太坊|钱包/i))sections.push('portfolio');
  if(has(/\blps?\b|liquidity pools?|提供流动性|流动性池/i)||has(/\b(?:range|band|bounds?)\b|区间/i)&&has(/\b(?:uni|pool|my|position)\b|我的/i))sections.push('lp');
  if(has(/katana/i)&&has(/positions|holdings|exposure|risk|持仓|风险/i))sections.push('loans');
  // Facts and explanations need a direct reply, even when they contain
  // action verbs ("how much do I hold?") or refer to a past decision.
  const factual=has(/^(?:how (?:much|many|long|far|close)|when (?:is|does|did|will)|why|explain|define|what (?:does|did|was|were)|which .*\b(?:was|did|earned|performed)\b)|什么意思|是多少|为什么|有多少|什么时候/i)
    &&!has(/\b(?:recommend|suggest|should|would you)\b|应该|建议|推荐/i);
  const advice=!factual&&has(/\b(?:suggest\w*|recommend\w*|best|better|safer?|riskiest|worst|should|would you|what (?:can|do) i do|what (?:now|next)|prioriti[sz]e|first|advice|advise|pick|choose|review|manage|analyse|analyze|improve|reduce|adjust|rebalance|exit|hold|sell|buy|switch|keep|pay off|repay|withdraw|unstake|add more|worth it|what do you think)\b|建议|推荐|应该|该不该|怎么做|怎么办|如何处理|先做|优先|安全|评估|分析|调整|选择|退出|减仓|加仓|还款|值得|继续持有/i);
  const portfolio=has(/\b(?:portfolio|defi|all (?:my )?(?:other )?(?:holdings|positions|investments)|everything|whole account|my positions|my holdings)\b|资产组合|全部仓位|所有持仓|我的持仓|整个账户/i);
  const follow=has(/^(?:(?:so|and|then|ok)[, ]+)?(?:why\b|how (?:much|about)\b|what (?:about|if|next|should|would|do)\b|should i\b|which\b|is (?:it|that)\b|can i\b|tell me more|为什么|那|多少|该|哪个|继续)/i);
  // A named new subject wins over the previous topic. Only carry scope,
  // never the previous balances, a prior instruction, or a forgotten turn.
  const continuation=follow||has(/^(?:(?:and|but|then|so)[, ]+)?(?:what(?:'s| is) (?:the |its |my )?(?:difference|downside|risk|fee|cost|total|value|price|balance|yield|rate)|how (?:can|does|do|would|long|far|close)|when (?:will|does|can)|is (?:this|there)|do I|could I|explain (?:that|why)|and (?:the )?(?:fees?|interest|rewards?)|还能|多久|收益呢)/i);
  const otherSubject=has(/\b(?:stocks?|shares?|etfs?|bonds?|treasuries|dividends?|gold|oil|news|fed|inflation|solana|sol|bnb|xrp|nvda|tsla|aapl)\b|股票|黄金|美债|新闻/i);
  const walletFollow=sections.length===1&&sections[0]==='portfolio'&&has(/\bwallet\b|钱包/i)&&
    !has(/\b(?:btc|eth|usdc|usdt|bitcoin|ethereum)\b/i)&&previous?.focus?.sections?.includes('vault');
  const prior=!previous?.forgotten&&continuation&&!otherSubject&&(!sections.length||walletFollow)&&!portfolio?previous?.focus:null;
  if(prior)sections.push(...prior.sections);
  const broad=portfolio&&!has(/^(?:what (?:is|does) (?:an? )?(?:defi|portfolio)\b|define\b|explain (?:defi|portfolio)\b)/i)&&(!sections.length||has(/\b(?:defi positions|every|all|whole|entire|overall|everything|not only)\b|整个|全部|所有/i))||
    !sections.length&&advice&&has(/^(?:what (?:should i do|would you do|now|next)(?: first| next| now| today)?|我该怎么办|下一步)[?？.!\s]*$/i)||!!prior?.broad;
  if(broad)sections.push('kat','locks','vault','uni','loans','lp');
  const each=broad||has(/\b(?:each|all|every|both|which (?:loan|debt)|rank)\b|每个|每笔|全部|所有|哪笔/i);
  const assess=has(/\b(?:at risk|how (?:am i|are (?:my|these)|is my) .*doing|what about|how about|which one|what now|risk assessment)\b|风险如何|怎么样|哪个好/i);
  const decision=advice||!factual&&(broad&&has(/risk|action|opinion|风险|看法/i)||assess&&(broad||prior&&previous?.decision));
  const exposure=has(/\b(?:borrow|leverage|invest|deposit|allocate|increase|open (?:a|an)|add (?:more|liquidity)|put money)\b|加仓|借入|增加流动性/i)&&!factual;
  return {sections:[...new Set(sections)],broad,each,exposure,decision:!!(decision&&(sections.length||portfolio))};
}

// Calibrate attention without removing the private portfolio context. A
// change of subject must outrank a high-risk item from an earlier exchange.
const sources={uni:['UNI Hub'],lp:['LP Book','LP 账本'],kat:['vKAT','avKAT'],loans:['Morpho'],
  vault:['Tiger Vault'],locks:['Fables'],guide:['LP Guide','LP 指南','Katana Strategy','Katana 策略'],
  calendar:['Earnings calendar','收益日历'],portfolio:['Portfolio','资产组合']};
export function prioritizeQuestion(focus,evidence){
  if(focus.broad||!focus.sections.length)return;
  const names=focus.sections.flatMap(s=>sources[s]||[]);
  if(!names.length)return;
  evidence.primarySources=names.filter(name=>evidence.facts.some(f=>f.source===name));
  const rank=f=>names.includes(f.source)?names.indexOf(f.source):names.length;
  evidence.facts.sort((a,b)=>rank(a)-rank(b));
}

// A short balance question has a checkable answer. Keep natural wording
// when it quotes the correct amount. Never replace a broad discussion,
// token-specific request, or allocation decision with this narrower read.
export function vaultBalanceRequest(question,focus){
  if(focus.broad||focus.decision||!focus.sections.includes('vault')||
    focus.sections.some(s=>!['vault','portfolio'].includes(s)))return null;
  // Only validate plain USD balance questions. Any additional subject,
  // currency, time frame or scenario belongs to the conversational model.
  const plain=question.toLowerCase().replaceAll('’',"'").replace(/^\s*(?:and|so|then)\b/,'')
    .replace(/\b(?:what(?:'s)?|how much|is|are|do|i|have|the|my|our|me|of|in|on|it|that|there|can you|show|tell|please|tiger|vault(?:'s)?|worth|balance|value|total|current|currently|right now|now|today|usd|dollars?|locked|liquid|unlocked|available|wallet|loose|uninvested)\b/g,'')
    .replace(/还有|请问|我的?|老虎|金库|钱包|里|现在|目前|总额|价值|余额|总共|多少|可用|锁定|美元|是|有|呢|了|的/g,'')
    .replace(/[\s,.?!，。？！]/g,'');
  if(plain)return null;
  if(!/\b(?:worth|balance|value|total|how much|liquid|unlocked|available)\b|多少|总额|价值|余额/i.test(question))return null;
  if(/\blocked\b|锁定/i.test(question))return 'locked';
  return /\b(?:wallet|liquid|unlocked|available|loose|uninvested)\b|钱包|可用/i.test(question)?'wallet':'total';
}

export function checkedVaultAnswer(kind,evidence,answer,zh,now){
  const v=evidence.vault;
  if(!Number.isFinite(v?.at)||now-v.at>=90000||!Number.isFinite(v[kind]))return zh?'我还无法核实 Tiger Vault 的最新余额。':'I couldn’t verify a fresh Tiger Vault balance.';
  const usd=n=>'$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const value=usd(v[kind]);
  const amounts=answer.replaceAll(',','').match(/\$\s*\d+(?:\.\d+)?/g)||[];
  if(amounts.some(n=>Number(n.slice(1))===Number(v[kind].toFixed(2)))&&!/loan health|upper edge|phishing|liquidation|清算|健康度/i.test(answer))return answer;
  if(kind==='locked')return zh?'Tiger Vault 锁定了 '+value+'。':value+' is locked in Tiger Vault.';
  if(kind==='wallet')return zh?'Tiger Vault 钱包中有 '+value+'，已排除 LP 和锁仓。':
    'Tiger Vault has '+value+' in wallet tokens outside LPs and locks.';
  return zh?'Tiger Vault 总值为 '+value+'，其中 LP '+usd(v.lp)+'，钱包 '+usd(v.wallet)+'，锁仓 '+usd(v.locked)+'。':
    'Tiger Vault is worth '+value+'. That includes '+usd(v.lp)+' in LPs, '+usd(v.wallet)+' in the wallet and '+usd(v.locked)+' locked.';
}

const string={type:'string'};
export function decisionFormat(fields,focus,evidence){
  const names=[];
  if(focus.each)for(const row of evidence.facts){
    if(!row.holding||names.includes(row.holding))continue;
    if(focus.broad||row.source==='Morpho'&&focus.sections.includes('loans')||
      ['LP Book','LP 账本'].includes(row.source)&&focus.sections.includes('lp')||
      ['avKAT','vKAT'].includes(row.source)&&focus.sections.includes('kat')||
      row.source==='Fables'&&focus.sections.includes('locks')||
      row.source==='Tiger Vault'&&focus.sections.includes('vault')||
      row.source==='UNI Hub'&&focus.sections.includes('uni'))names.push(row.holding);
  }
  // One mandatory short assessment per holding, in a single paid response.
  // The model cannot silently skip e.g. a lock when reviewing all positions.
  const strict=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
  const steps=names.length>1?{positions:strict(Object.fromEntries(names.map(n=>[n,string])))}:{};
  const schema=strict({...fields,basis:string,...steps,revisit:string});
  return {format:{type:'json_schema',name:'position_decision',strict:true,schema}};
}

export const decisionRules=[
  'In answer give a single clear first-person recommendation for the exact decision, naming the position and the priority. Pick one course of action. If action must wait, state precisely what you would wait for.',
  'In basis give the strongest reason in one or two natural sentences using the most relevant verified numbers, the main trade-off and why you prefer this over the alternative. No generic checklist. Use the user’s units and time horizon.',
  'If positions is present, give each key a short distinct action and the specific figure or constraint that justifies it. Do not repeat the key. Name missing coverage in basis. A saved-only position needs a fresh check before action.',
  'In revisit state a concrete observable change that would change your view. Prefer a verified threshold or expiry over vague calls to monitor. Avoid repeating the answer.',
  'Sound like a conversation. Do not start each paragraph with the name of a field or repeat the question. Keep the entire answer concise, plain text, with no headings. Use the language of the question for every value.'
].join(' ');

export function decisionText(out,format){
  const line=s=>typeof s==='string'&&s.trim()?s.trim():null;
  const names=format.format.schema.properties.positions?.required||[];
  if(!line(out.answer)||!line(out.basis)||!line(out.revisit)||names.some(n=>!line(out.positions?.[n])))return '';
  return [line(out.answer),line(out.basis),names.map(n=>n+' · '+line(out.positions[n])).join('\n'),line(out.revisit)]
    .filter(Boolean).join('\n\n');
}
