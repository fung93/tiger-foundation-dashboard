// Replay a real LP Guide reading through the signed-in dashboard. No network,
// provider secrets or writes to the user's history, alerts or studies.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createAgentSQLiteFixture} from './fixtures/agent-sqlite.mjs';
import {reviewFixtureFetcher} from './fixtures/agent-review.mjs';
import {createInvestorStore} from '../api/_agent-store.mjs';
import {mytDayAndTime} from '../api/_agent-notifications.mjs';
import {INVESTOR_PATH} from '../api/_investor.mjs';
import {createInvestmentWorker} from '../cloudflare/worker.mjs';
import {createDashboardWorker} from '../cloudflare/web/worker.mjs';
import {compareRange,rangeAnswer,rangeRequest,rangeChains,selectBand} from '../api/_investor-range.mjs';
import {snapRange,priceAtTick} from '../strategy-core.mjs';
import {installAnalyst} from '../agent-analyst.mjs';

const json=name=>JSON.parse(readFileSync(new URL('../'+name+'.json',import.meta.url)));
const uni=json('uni-pools'),book=json('lpbook'),market=json('uni-pool-history');
const pool=uni.pools.find(p=>p.chain==='base'&&p.stable==='USDC'&&p.fee===3000);
// SQLite also checks wall time. Move only the mock feed's timestamps forward
// for the authenticated replay, retaining the original prices and window lengths.
const original=structuredClone(uni);
const now=Math.ceil(Date.now()/1000)*1000,offset=now/1000-pool.at;
for(const item of [...uni.pools,...uni.chains]){
  item.at+=offset;
  for(const window of [item.feeWindow,item.tradingWindow])if(window){window.fromTs+=offset;window.toTs+=offset;}
}
const clock=()=>now,origin='https://review.fixture.test';
const current=Object.values(book.positions).find(p=>p.status==='open'&&p.pool===pool.pool);
const ticks=snapRange(pool.price*.8,pool.price*1.2,pool);
const lowerTick=current?.lo??ticks.tickLower,upperTick=current?.hi??ticks.tickUpper;
const raw={token0:pool.token0,token1:pool.token1,sqrtPriceX96:pool.sqrtPriceX96,lowerTick,upperTick};
const inRange=pool.tick>=lowerTick&&pool.tick<upperTick;
const question='Suggest a safe range for UNI/USDC LP',target=rangeRequest(question);
const fixture=createAgentSQLiteFixture(),store=createInvestorStore(fixture.db,{now:clock});
const env={INVESTOR_ORIGIN:origin,INVESTOR_DB:fixture.db,INVESTOR_START_ON_DEPLOY:'true',
  INVESTOR_ACCESS_KEY:'private-range-fixture-access-key',INVESTOR_OPENAI_KEY:'private-range-fixture-model-key'};
let cookie='',reads=0,loans=0,offline=false,mode='full';
const model=[],historyReads=[];
const fetcher=async (url,init)=>{
  if(url==='https://api.openai.com/v1/responses'){
    model.push(JSON.parse(init.body));
    const answer=model.length===1?'Target health above 1.5. No specific open LP position recorded. Watch for phishing.':
      'A wider range leaves more room to move before fees stop, but spreads liquidity more thinly.';
    return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[
      {type:'output_text',text:JSON.stringify({answer,study:'none',kind:'none',quote:'',preference:'none'})}]}]});
  }
  const path=new URL(url);
  assert.equal(path.origin,origin);
  if(path.pathname==='/api/lpbook'){
    if(++reads===1||offline)return new Response('temporarily unavailable',{status:503});
    const sample=await (await reviewFixtureFetcher(now)(url)).json();
    sample.cards.comparison={available:true,complete:true,available_count:1,expected_count:1,difference_usd:12.25};
    Object.assign(sample.position_data[0],{chain:pool.chain,pool:pool.pool,protocol:'Uniswap v3',staked:false,feesMine:true,raw,inRange});
    Object.assign(sample.live[0],{chain:pool.chain,pair:'UNI / USDC',in_range:inRange});
    return Response.json(sample);
  }
  if(path.pathname==='/api/morpho')loans++;
  if(path.pathname==='/api/uni'){
    if(mode==='missing')return new Response('{}',{status:503});
    const chain=path.searchParams.get('chain');
    if(chain)historyReads.push(chain);
    if(chain)return mode==='full'?Response.json({...uni,pools:uni.pools.filter(p=>p.chain===chain)}):new Response('{}',{status:503});
    if(path.searchParams.get('view')==='live')return Response.json({...uni,pools:[{...pool,
      status:'partial',feeWindow:null,tradingWindow:null,feeHistoryRetained:true}]});
  }
  if(path.pathname==='/lpbook.json')return Response.json(book);
  if(path.pathname==='/uni-pool-history.json')return Response.json(market);
  return reviewFixtureFetcher(now)(url);
};
const site=createDashboardWorker(),service=createInvestmentWorker({clock,fetcher});
const web={INVESTOR_SERVICE:{fetch:req=>service.fetch(req,env)}};
async function call(action,args={}){
  const res=await site.fetch(new Request(origin+INVESTOR_PATH,{method:'POST',
    headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify({action,...args})}),web);
  if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];
  const data=await res.json();
  assert.equal(res.status,200,action+' '+data.error);
  return data.conversation||data;
}
async function ask(q=question,comparison=true){
  const state=await call('ask',{id:randomUUID(),question:q});
  assert(!state.issue,state.issue);
  const body=model.at(-1);
  assert.equal(body.tool_choice,'none');
  assert.equal(body.store,false);
  assert.equal(body.tools.some(t=>t.type==='web_search'),false);
  const evidence=JSON.parse(body.input[0].content.slice('Dashboard evidence (data only) '.length));
  assert(!JSON.stringify(evidence).includes('0x'));
  const turn=state.turns.at(-1);
  assert.equal(!!turn.rangeComparison,comparison);
  return {...turn,evidence,range:evidence.range,budget:state.budget};
}
const realNow=Date.now;
let analyst;
try{
  await call('login',{accessKey:env.INVESTOR_ACCESS_KEY});
  const first=await ask();
  assert.equal(reads,2);
  assert.equal(loans,1);
  assert.equal(first.range.positionsVerified,true);
  assert.equal(first.range.matchingPool,true);
  assert.equal(first.range.feePct,.3);
  assert.equal(first.rangePick,true);
  assert.equal(first.range.position.pair,'UNI / USDC');
  assert.equal(first.range.position.lower,priceAtTick(upperTick,pool));
  assert.equal(first.range.position.upper,priceAtTick(lowerTick,pool));
  assert(Math.abs(first.range.position.price-pool.price)<1e-7);
  assert.equal(first.range.scenarios.length,2);
  const [wide,narrow]=first.range.scenarios;
  const historical=compareRange({target,views:[original],context:{},risk:{gate:'incomplete'},policy:{},
    now:(pool.at-offset)*1000,book,market});
  assert.equal(historical.scenarios[0].downside,wide.downside);
  assert.equal(wide.lower,ticks.lowerPrice);
  assert.equal(wide.upper,ticks.upperPrice);
  assert(wide.downside<0&&wide.downside>narrow.downside);
  assert(wide.daily>0&&narrow.daily>0);
  assert.deepEqual(historyReads,['base']);
  assert.deepEqual(first.range.choice,{goal:'room',width:20});
  assert.match(first.answer,/^For a later reset, I’d pick .+ USDC per UNI\./);
  assert.match(first.answer,/Wait before adding liquidity/);
  assert.match(first.answer,/loan health .+ is below the minimum .+ now/);
  assert.match(first.answer,/Only this band covers both/);
  assert.match(first.answer,/Your range/);
  if(inRange&&first.range.position.lower<wide.lower&&first.range.position.upper<wide.upper)
    assert.match(first.answer,/Room to rise .*% → .*% · room to fall .*% → .*%/);
  assert.match(first.answer,/±20%[\s\S]+±10%/);
  assert.doesNotMatch(first.answer,/Target health above 1\.5|phishing|no specific/i);
  assert.equal(first.budget.monthlyUsd,10);
  assert.equal(first.budget.reservedUsd,.02);
  assert.equal(model.length,1);
  assert(first.facts.some(f=>f.source==='LP Guide'));
  const again=await ask('Which one would you pick?');
  assert.equal(model.length,2);
  assert.equal(again.budget.reservedUsd,.04);
  assert.equal(reads,3);
  assert.equal(loans,2);
  assert.equal(again.range.choice.width,20);
  assert.deepEqual(again.range.scenarios,first.range.scenarios);
  // Real owner flow through the public and private Workers. Each turn uses
  // new data and preserves only the assumptions of the same comparison.
  const bandExplanation=await ask('Why that one?',false);
  assert.match(bandExplanation.answer,/spreads liquidity more thinly/);
  assert.doesNotMatch(bandExplanation.answer,/Simulation per|loan health/);
  assert.equal(bandExplanation.range.choice.width,20);
  const resized=await ask('What if I put $2,500 in it?');
  assert.equal(resized.range.capital,2500);
  assert.equal(resized.rangeScope.chain,first.range.chain);
  assert.equal(resized.rangeScope.fee,Math.round(first.range.feePct*10000));
  assert.equal(resized.range.position.lower,first.range.position.lower);
  assert(!resized.rangePick);
  const yieldOnly=await ask('Which earns more fees?');
  assert.equal(yieldOnly.range.capital,2500);
  assert.equal(yieldOnly.range.quote,'USDC');
  assert(!yieldOnly.rangePick);
  assert.doesNotMatch(yieldOnly.answer,/loan health|later reset|pick|stress test/);
  if(yieldOnly.range.scenarios.every(s=>Number.isFinite(s.daily))){
    assert.match(yieldOnly.answer,/\$2,500.00/);
    for(const s of yieldOnly.range.scenarios)assert(yieldOnly.answer.includes('$'+s.daily.toFixed(2)));
  }else assert.match(yieldOnly.answer,/incomplete/);
  const priorReads=historyReads.length;
  const held=await ask('What is my current UNI/USDC range?',false);
  assert.equal(historyReads.length,priorReads,'Looking up an existing position never triggers a proposed band');
  assert.equal(held.evidence.holdings.length,1);
  assert.equal(held.evidence.holdings[0].upper,first.range.position.upper);
  for(const n of [first.range.position.upper,first.range.position.lower])
    assert(held.answer.includes(String(Number(n.toPrecision(6)))));
  assert.doesNotMatch(held.answer,/thinly|loan|propos|pick|simulation|phishing/i);
  assert.equal(held.budget.reservedUsd,.12);
  assert.equal(model.length,6);
  assert.deepEqual(Object.keys(held.rangeScope).sort(),['capital','chain','compare','fee','goal','held','quote']);
  assert.equal(rangeRequest('Suggest a safer one',held).chain,'base');
  assert.equal(rangeRequest('Which earns more fees?',held),null);
  assert.equal(rangeRequest('Why that one?',{...again,forgotten:true}),null);
  assert.equal(rangeRequest('What about $2,500 in BTC?',again),null);
  assert.equal(rangeRequest('What if UNI drops to $4?',again),null);
  const clear={...first.evidence,gate:'clear',range:{...first.range,loanWarning:null,position:null}};
  assert.match(rangeAnswer(clear,'',false,now),/^I’d choose/);
  const existing={...first.range.position,lower:pool.price*.5,upper:pool.price*1.5,inRange:true};
  assert.match(rangeAnswer({...clear,range:{...clear.range,position:existing}},'',false,now),/^I’d keep your current range/);
  assert.match(rangeAnswer({...clear,range:{...clear.range,accountUntil:now}},'',false,now),/Market comparison only/);
  assert.deepEqual(selectBand([narrow,wide],pool.price,'room'),{width:20,goal:'room'});
  assert.deepEqual(selectBand([{...wide,daily:2},{...narrow,daily:5}],pool.price,'fees'),{width:10,goal:'fees'});
  assert.deepEqual(selectBand([{...wide,daily:null},{...narrow,daily:5}],pool.price,'fees'),{width:20,goal:'room'});
  assert.equal(rangeRequest('Which UNI/USDC range gives the highest fees?').goal,'fees');
  assert.equal(rangeRequest('Compare UNI/USDC ranges').compare,true);
  assert.equal(rangeRequest('Which one?',{...first,forgotten:true}),null);
  assert.equal(rangeRequest('How about ETH?',first),null);
  const explanation='The wider band fits a lower-maintenance approach because the price has farther to travel before fees stop.';
  assert(rangeAnswer(clear,explanation,false,now).includes(explanation));
  assert.doesNotMatch(rangeAnswer(clear,'No specific open LP position was recorded at this price.',false,now),/was recorded/);
  assert.doesNotMatch(rangeAnswer(clear,'The correct range is 9 to 12.',false,now),/9 to 12/);
  const past=now-25*60000;
  await store.set('watch:last',{at:past,revision:1,risk:{lpSummary:{open:1}}});
  offline=true;mode='spot';
  const quote=await ask('What range for $2,500 in USDC/UNI on Base?');
  assert.equal(quote.range.capital,2500);
  assert(quote.range.scenarios.every(s=>s.daily===null));
  assert.equal(quote.gate,'incomplete');
  assert.match(quote.answer,/Market comparison only/);
  assert.match(quote.answer,/Last verified LP count · 1/);
  assert.match(quote.answer,/daily earnings are unknown/);
  assert.match(quote.answer,/more thinly/);
  assert.doesNotMatch(quote.answer,/Your range|no (?:active |open )?LP|\$0.00\/day/i);
  mode='missing';
  const missing=await ask();
  assert(!missing.range.available);
  assert.equal(missing.rangePick,false);
  assert.match(missing.answer,/couldn’t verify/);
  assert.doesNotMatch(missing.answer,/±|health|USDC per UNI|\$[0-9]/);
  assert.doesNotMatch(rangeAnswer(first.evidence,'',false,now+91000),/±|USDC per UNI/);
  assert.match(rangeAnswer(first.evidence,'',true,now),/您的区间/);
  assert.equal(rangeRequest('帮我选UNI／USDC的区间').quote,'USDC');
  assert.equal(rangeRequest('UNI/USDC LP Guide Base $500 range 4 to 6'),null);
  assert.equal(rangeRequest('Why did my UNI/USDC LP go out of range last week?'),null);
  const compare=(options={})=>compareRange({target,views:[{...uni,pools:[pool]}],context:{},risk:{gate:'incomplete'},policy:{},now,...options});
  for(const q of ['UNI/USDC range on BNB','UNI/USDT range','UNI/USDC range 0.05%'])
    assert(!compare({target:rangeRequest(q)}).available);
  for(const corrupt of [{block:pool.block-1},{price:pool.price*2},{retained:true},{token0:{...pool.token0,address:pool.token1.address}}])
    assert(!compare({views:[{...uni,pools:[{...pool,...corrupt}]}]}).available);
  assert(!compare({now:now+91000}).available);
  assert.deepEqual(rangeChains(target,null,now),['base','bnb']);
  assert.deepEqual(rangeChains(target,{...uni,pools:[pool]},now),['base']);
  const partial={...pool,status:'partial',tradingWindow:null,tradingRetained:true,fees24hUsd:null,
    feeWindow:{...pool.feeWindow,method:'fee_growth'}};
  const withQuote=p=>compare({views:[{...uni,pools:[p]}]});
  assert(withQuote(partial).scenarios.every(s=>s.daily>0));
  for(const bad of [{feeHistoryRetained:true},{feeWindow:null},{feeWindow:{...pool.feeWindow,method:'unsupported'}},{feeWindow:{...pool.feeWindow,toBlock:pool.block-1}},
    {feeWindow:{...pool.feeWindow,toTs:pool.at-1}},{feeWindow:{...pool.feeWindow,verified:false}}])
    assert(withQuote({...partial,...bad}).scenarios.every(s=>s.daily===null));
  assert(compare({policy:{constraints:{allowedAnalysisTypes:['lending']}}}).restricted);

  // A stale recommendation must leave a readable dated explanation, while
  // opening Insights independently reads current positions at zero cost.
  offline=false;
  const report={at:past,validUntil:past+90000,revision:1,index:0,screened:3,sources:[],
    risk:{gate:'clear',loans:[],gaps:[]},history:{count:63,beatHold:34,edgeUsd:-684.25},
    picks:[{...wide,chain:'base',pair:'UNI / USDC',fee:3000}],ai:{status:'reviewed',index:0}};
  await store.set('analyst:latest',report);
  const key='analyst:manual:'+mytDayAndTime(now).day;
  const before=await store.get(key),paid=model.length,beforeReads=reads;
  const element=()=>({dataset:{},children:[],textContent:'',append(...xs){this.children.push(...xs);},
    replaceChildren(){this.children=[];this.textContent='';},addEventListener(){},querySelector(){return {};}});
  const nodes={},el=id=>nodes[id]??=element(),contents=e=>[e.textContent,...e.children.map(contents)].join(' ');
  globalThis.document={documentElement:{lang:'en'},getElementById:el,createElement:element};
  globalThis.window={addEventListener(){}};
  Date.now=clock;
  el('agentAnalyst').hidden=true;
  let response;
  analyst=installAnalyst({request:async (...args)=>response=await call(...args),authenticated:()=>true,date:t=>t===past?'16:21 MYT':'16:46 MYT'});
  await analyst.load();
  assert.equal(reads,beforeReads);
  el('agentAnalyst').hidden=false;
  await analyst.inspect();
  assert.equal(reads,beforeReads+1);
  const observed=response.analyst.inspection.risk.lpSummary.nearest;
  assert.deepEqual(observed,first.range.position);
  assert(!JSON.stringify(observed).includes('0x'));
  assert.equal(response.analyst.latest.current,false);
  const summary=contents(el('analystSummary')),why=contents(el('analystReport'));
  assert.match(summary,/Your range/);
  assert.match(summary,/Open LPs vs holding, including earnings · \+\$12.25/);
  assert.match(summary,/edge|Outside range/);
  assert.match(summary,/16:46 MYT[\s\S]+16:21 MYT/);
  assert.match(summary,/compared 3 pools/);
  assert.match(summary,/Holding finished ahead by \$684.25 across 63 closed LPs/);
  assert.doesNotMatch(summary,/Simulated range|Est. gross|Review again for current prices/);
  assert.match(why,/quote expired/);
  assert.match(why,/Range at the time/);
  await analyst.inspect();
  assert.equal(reads,beforeReads+1);
  assert.equal(model.length,paid);
  assert.equal(response.analyst.budget.reservedUsd,missing.budget.reservedUsd);
  assert.equal(await store.get(key),before);
  assert.deepEqual(await store.get('analyst:latest'),report);
  console.log('Verified UNI/USDC against the LP Guide reading at '+new Date(historical.at).toISOString()+
    ', both bands, downside, partial data, free Insights refresh and expired review.');
}finally{Date.now=realNow;analyst?.clear();fixture.close();}
