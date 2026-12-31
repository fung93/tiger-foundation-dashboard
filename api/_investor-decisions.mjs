// Prefetch the owner's relevant readings before the first model call. This
// chooses sources only. OpenAI writes the recommendation and explanation.
export function positionFocus(question,previous){
  const has=re=>re.test(question);
  const sections=[];
  if(has(/\b(?:a?vkat|kat|katana|staking|stake[ds]?|compound(?:ing|ed)?)\b|质押|复利|投票/i))sections.push('kat');
  if(has(/\b(?:tiger\s+vault|vaults?)\b|金库/i)&&(!sections.includes('kat')||has(/tiger|老虎/i)))sections.push('vault');
  if(has(/\b(?:ve)?fables?\b|robinhood|escrow|\blocks?\b|锁仓|解锁/i))sections.push('locks');
  if(has(/\buni\b|uni\s*hub/i))sections.push('uni');
  if(has(/\b(?:katana strategy|lp guide)\b|Katana\s*策略|LP\s*指南/i))sections.push('guide');
  if(has(/\b(?:morpho|lending|loans?|debt|borrow\w*|repay\w*|liquidat\w*|collateral|ltv|lltv|hf|health|vbeth|vbwbtc|vbusdc)\b|借贷|贷款|负债|债务|偿还|还款|清算|抵押|健康度/i))sections.push('loans');
  if(has(/\b(?:btc|bitcoin|eth|ethereum|wbtc|weth|usdc|usdt|wallet)\b|比特币|以太坊|钱包/i))sections.push('portfolio');
  if(has(/\blps?\b|liquidity pools?|提供流动性|流动性池/i))sections.push('lp');
  if(has(/katana/i)&&has(/positions|holdings|exposure|risk|持仓|风险/i))sections.push('loans');
  const advice=has(/\b(?:suggest\w*|recommend\w*|best|better|safer?|riskiest|worst|should|would you|what (?:can|do) i do|what (?:now|next)|prioriti[sz]e|first|advice|advise|pick|choose|review|manage|analyse|analyze|improve|reduce|adjust|rebalance|exit|hold|sell|buy|switch|keep|pay off|repay|withdraw|unstake|add more|worth it|what do you think)\b|建议|推荐|应该|该不该|怎么做|怎么办|如何处理|先做|优先|安全|评估|分析|调整|选择|退出|减仓|加仓|还款|值得|继续持有/i);
  const portfolio=has(/\b(?:portfolio|defi|all (?:my )?(?:other )?(?:holdings|positions|investments)|everything|whole account|my positions|my holdings)\b|资产组合|全部仓位|所有持仓|我的持仓|整个账户/i);
  const follow=has(/^(?:(?:so|and|then|ok)[, ]+)?(?:why\b|how (?:much|about)\b|what (?:about|if|next|should|would|do)\b|should i\b|which\b|is (?:it|that)\b|can i\b|tell me more|为什么|那|多少|该|哪个|继续)/i);
  const prior=!previous?.forgotten&&follow&&!sections.length&&!portfolio?previous?.focus:null;
  if(prior)sections.push(...prior.sections);
  const broad=portfolio&&(!sections.length||has(/\b(?:defi positions|every|all|whole|entire|overall|everything|not only)\b|整个|全部|所有/i))||
    !sections.length&&advice&&has(/^(?:what (?:should i do|would you do|now|next)(?: first| next| now| today)?|我该怎么办|下一步)[?？.!\s]*$/i)||!!prior?.broad;
  if(broad)sections.push('kat','locks','vault','uni','loans','lp');
  const each=broad||has(/\b(?:each|all|every|both|which (?:loan|debt)|rank)\b|每个|每笔|全部|所有|哪笔/i);
  const assess=has(/\b(?:at risk|how (?:am i|are (?:my|these)|is my) .*doing|what about|how about|which one|what now|risk assessment)\b|风险如何|怎么样|哪个好/i);
  const decision=advice||broad&&has(/risk|action|opinion|风险|看法/i)||assess&&(broad||previous?.decision);
  return {sections:[...new Set(sections)],broad,each,decision:!!(decision&&(sections.length||portfolio))};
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
  'In basis explain why using the most relevant verified numbers, the main trade-off and why you prefer this over the alternative. No generic checklist. Use the user’s units and time horizon.',
  'If positions is present, give each key a short distinct action and the specific figure or constraint that justifies it. Do not repeat the key. Name missing coverage in basis. A saved-only position needs a fresh check before action.',
  'In revisit state a concrete observable change that would change your view. Prefer a verified threshold or expiry over vague calls to monitor. Avoid repeating the answer.',
  'Keep the entire answer concise, plain text, with no headings. Use the language of the question for every value.'
].join(' ');

export function decisionText(out,format){
  const line=s=>typeof s==='string'&&s.trim()?s.trim():null;
  const names=format.format.schema.properties.positions?.required||[];
  if(!line(out.answer)||!line(out.basis)||!line(out.revisit)||names.some(n=>!line(out.positions?.[n])))return '';
  return [line(out.answer),line(out.basis),names.map(n=>n+' · '+line(out.positions[n])).join('\n'),line(out.revisit)]
    .filter(Boolean).join('\n\n');
}
