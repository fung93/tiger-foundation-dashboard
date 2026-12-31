import {VAULT_WALLET} from '../vault-config.mjs';
// Local replay of the saved portfolio plus controlled market and provider
// responses. No network, production login or owner memory writes.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createInvestmentWorker} from '../cloudflare/worker.mjs';
import {createDashboardWorker} from '../cloudflare/web/worker.mjs';
import {investorFetch} from '../api/_investor.mjs';
import {loadAgentContext} from '../api/_agent-context.mjs';
import {reviewFixtureFetcher} from './fixtures/agent-review.mjs';
import {questionFacts} from '../api/_investor-facts.mjs';
import {positionFocus,decisionFormat,decisionText,vaultBalanceRequest} from '../api/_investor-decisions.mjs';
import {createAgentSQLiteFixture} from './fixtures/agent-sqlite.mjs';
import {INVESTOR_MARKETS,WALLET,targetMetrics} from '../morpho-core.mjs';
import {mytDate} from '../earnings-core.mjs';
import {strategyFixture} from './fixtures/uni-strategy.mjs';

const actual=JSON.parse(readFileSync(new URL('../data.json',import.meta.url)));
const origin='https://review.fixture.test',now=Math.floor(Date.now()/1000)*1000,clock=()=>now;
const ts=now/1000,at=new Date(now).toISOString(),source=reviewFixtureFetcher(now),reads=[];
const markets=await (await source(origin+'/api/morpho')).json();
const eth=INVESTOR_MARKETS.find(m=>m.key==='eth-usdc');
const loan={...eth,ts,block:markets.block,collateral_amount:1,debt_amount:1000,collateral_usd:2000,
  oracle_collateral_usd:1900,debt_usd:1000,liquidation_usd:1634,liquidation_debt_amount:1634,health:1.634,ltv:1000/1900,loan_usd:1,
  interest_accrued:true,raw:{debt:'1000000000',collateral:'1000000000000000000',oracle_price:'1900000000000000000000000000',
    lltv:'860000000000000000',liquidation_debt:'1634000000',borrow_shares:'1000000000000000',
    total_borrow_assets:'999999999',total_borrow_shares:'999999999000000',liquidity:'10000000000'}};
const withEth={...markets,markets:[...markets.markets,loan],market_ids:INVESTOR_MARKETS.map(m=>m.id)};
const tagged=actual.chains.katana.defi_positions.find(p=>p.market_id===eth.id);
const old={type:'Lending',market_id:eth.id,collateral:{token:'vbETH'},debt:{token:'vbUSDC',amount:998.123456},health:1.7};
const saved=structuredClone(actual);
if(!tagged)saved.chains.katana.defi_positions.push(old);
const locks=[{wallet:WALLET,locked:{token:'FABLES',amount:164.096},value_usd:1.48,note:'164 FABLES locked · unlocks 2027-04-27'}];
const holdings={schemaVersion:'katana-holdings-v1',head:111,head_ts:ts,kat_usd:.02,
  network:{locked:1500,kat_supply:2000,avkat_rate:1.1,locks:8,avkat_supply:100,avkat_kat:110},
  holdings:{vkat:{amount:320,value_usd:6.4},avkat:{amount:100,wallet_amount:10,collateral_amount:90}},
  locks:[{wallet:WALLET,kat:320}]};
const f=strategyFixture('topup'),market={...f.trade,schemaVersion:'uni-market-view-v1'};
// Shift this synthetic ledger and both of its quotes together. Keep their
// relative times and token movements intact.
const offset=ts-Date.parse(f.lpView.generated)/1000;
for(const row of [...f.book.events,...Object.values(f.book.chains),...Object.values(market.quotes)])row.ts+=offset;
f.lpView.generated=at;
for(const w of market.wallets)Object.assign(w,{raw:'0',ts:market.quotes[w.chain].ts,block:market.quotes[w.chain].block});
const datasets={
  '/api/morpho?view=positions':withEth,'/data.json':saved,
  '/api/vault':{...saved.vault,address:VAULT_WALLET,at},
  '/api/fables':{at,fables_usd:.009,locks,lps:[]},
  '/api/vkat?view=holdings':holdings,
  '/api/vkat?view=compounding':{schemaVersion:'avkat-compounds-v1',at:ts,days:Array.from({length:7},(_,i)=>({
    date:mytDate(ts-i*86400),kat:10+i,count:1,mcp:1,usd:1})),rates:Array.from({length:8},(_,i)=>String(BigInt(1100-i)*10n**15n))},
  '/api/uni?view=market':market,'/api/uni?view=strategy':{schemaVersion:'uni-strategy-view-v1',book:f.book,complete:true},
  '/api/lpbook?scope=uni':f.lpView
};
const dataBinding={fetch:async req=>{
  assert.equal(req.method,'GET');assert(!req.headers.has('cookie')&&!req.headers.has('authorization'));
  const url=new URL(req.url),path=url.pathname+url.search;
  reads.push(path);
  return Object.hasOwn(datasets,path)?Response.json(datasets[path]):source(req.url);
}};
const env={INVESTOR_ORIGIN:origin,INVESTOR_DATA:dataBinding};
const fetcher=investorFetch(env,()=>{throw Error('network access forbidden');});
const review='Review all my DeFi positions. What should I do first?';
const focus=positionFocus(review);
const facts=(extra={})=>questionFacts({origin,fetcher,clock,loadContext:loadAgentContext,question:review,zh:false,
  requested:['portfolio',...focus.sections],policy:{},settings:{},...extra});
const joined=r=>r.facts.map(f=>f.detail).join('\n');
const full=await facts(),text=joined(full);
assert(focus.broad&&focus.decision);
assert(reads.includes('/api/morpho?view=positions'));
assert.match(text,/vbETH \/ vbUSDC .*debt 1000.000000 vbUSDC.*health 1.6340/);
assert.match(text,/vbETH \/ vbUSDC .*liquidation below 1162.79069/);
assert.match(text,/Capital \$260.00 · value \$250.00 · P&L −\$10.00/);
assert.match(text,/locked .*6\.40/);
assert.match(text,/100\.0000 avKAT .*wallet 10\.0000 .*collateral 90\.0000 .*1\.100000 KAT\/avKAT/);
assert.match(text,/164\.096000 FABLES locked .*unlock date 2027-04-27/);
if(saved.vault.complete)assert(text.includes('Total $'+saved.vault.total_usd.toFixed(2)));
assert.doesNotMatch(JSON.stringify(full),/0x[\da-f]{32,}/i);
const result=await facts({question:'How much to repay on vbETH to health 2?'});
assert.match(joined(await facts({question:'What if vbETH falls 20%?'})),/ETH -20%.*eth-usdc health 1\.307/);
assert.match(joined(result),/vbETH \/ vbUSDC · target health 2 · repay 183 vbUSDC/);
loan.raw.debt='900000000';
assert.doesNotMatch(joined(await facts({question:'vbETH to health 2'})),/vbETH \/ vbUSDC · target health/);
loan.raw.debt='1000000000';
const reset=await facts({settings:{healthThreshold:1.5,ltvThreshold:70}});
assert.match(joined(reset),/vbETH \/ vbUSDC · over limit under stress only/);
assert.match(joined(reset),/vbETH \/ vbUSDC · buffer for a 15% oracle fall/);
const current=await facts({settings:{healthThreshold:1.7,ltvThreshold:50}});
assert.match(joined(current),/vbETH \/ vbUSDC · restore current limits · target health 1.72 · repay 50 vbUSDC/);
const original=markets.markets.find(m=>m.key==='avkat-kat');
if(original?.raw?.debt&&original.interest_accrued&&original.health>0&&original.health<2){
  const amount=targetMetrics(original,2);
  const quoted=joined(result).match(/avKAT \/ KAT · target health 2 · repay ([\d.]+) KAT/);
  assert(quoted);
  const [units,part='']=quoted[1].split('.');
  const diff=BigInt(units+part.padEnd(18,'0'))-BigInt(amount.repay_raw);
  assert(diff>=0n&&diff<10n**12n,'Display rounding must never underpay the raw KAT amount');
}
// Simulate the old four-market response. A real saved position outside
// that response must stay visible without authorizing deployment.
datasets['/api/morpho?view=positions']=markets;
const partial=await facts({question:'repay to health 2'});
assert.equal(partial.gate,'incomplete');
assert(joined(partial).includes('vbETH / vbUSDC · saved only, current amounts unknown · debt '+(tagged||old).debt.amount.toFixed(6)));
assert.doesNotMatch(joined(partial),/vbETH \/ vbUSDC · target health|No outstanding debt/);
datasets['/api/morpho?view=positions']=withEth;
datasets['/api/vault']={...saved.vault,address:VAULT_WALLET,at,total_usd:999999};
datasets['/api/fables'].at=new Date(now-91000).toISOString();
holdings.holdings.vkat.amount=9999;
const rejected=await facts();
for(const source of ['Fables','Tiger Vault','vKAT'])assert(rejected.facts.some(f=>f.source===source&&!f.at),source);
assert.doesNotMatch(joined(rejected),/999999\.00|9999\.0000 KAT|unlock date/);
datasets['/api/vault']={...saved.vault,address:VAULT_WALLET,at};
datasets['/api/fables'].at=at;
holdings.holdings.vkat.amount=320;

const schema=decisionFormat({},focus,full),keys=schema.format.schema.properties.positions.required;
for(const name of ['UNI Hub','vbETH / vbUSDC','avKAT','vKAT','veFABLES','vbWBTC / vbUSDC #1001'])assert(keys.includes(name),name);
assert.equal(decisionText({answer:'I would wait.',basis:'Unknown',revisit:'Refresh',positions:{}},schema),'');
assert.deepEqual(positionFocus('Should I keep my avKAT?').sections,['kat']);
assert(positionFocus('我应该先还哪笔贷款？').decision);
assert(positionFocus('How much?',{focus}).broad);
assert(!positionFocus('How much?',{focus,forgotten:true}).broad);
assert(positionFocus('我的质押应该怎么办？').sections.includes('kat'));
assert(!positionFocus('Explain dividend taxes.').decision);
assert(!positionFocus('How much UNI do I hold?').decision);
assert(!positionFocus('Which LP performed worst last week?').decision);
assert(!positionFocus('What is DeFi?').broad);
assert(!positionFocus('What about an ETF?',{focus,decision:true}).broad);
for(const q of ['How much ETH is in my Tiger Vault?', 'How much did my Vault earn yesterday?', 'How much should I withdraw from my Tiger Vault?']){
  assert.equal(vaultBalanceRequest(q,positionFocus(q)),null,q);
}
const afterVault={focus:positionFocus('What’s my Tiger Vault worth?')};
for(const q of ['How much is the APY?', 'How much is BNB worth?', 'How much would I lose if prices fall 10%?',
  'How much is my Tiger Vault worth in MYR?', 'What is the value of my shares?', 'How much is in my Tiger Vault and how has it changed?']){
  assert.equal(vaultBalanceRequest(q,positionFocus(q,afterVault)),null,q);
}
for(const [q,kind] of [['What’s the total value?','total'],['And how much is locked?','locked'],['How much is liquid?','wallet'],['我的金库总额是多少？','total']]){
  assert.equal(vaultBalanceRequest(q,positionFocus(q,afterVault)),kind,q);
}
assert(!positionFocus('What should I do with NVDA?').broad);
const katana=positionFocus('Review all my Katana positions');
assert(katana.sections.includes('kat')&&katana.sections.includes('loans')&&katana.decision);
assert(positionFocus('How are my DeFi positions doing?').decision);

// Exercise the real signed-in route and the OpenAI request contract. Only
// the completion itself is simulated. Each user turn must reload the data.
const fixture=createAgentSQLiteFixture(),accessKey='test-access-12345678900000000',calls=[];
Object.assign(env,{INVESTOR_DB:fixture.db,INVESTOR_ACCESS_KEY:accessKey,INVESTOR_OPENAI_KEY:'fixture-test-private-provider'});
const external=async(url,init)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');
  const body=JSON.parse(init.body),format=body.text.format;
  calls.push(body);
  const names=format.schema.properties.positions?.required||[];
  const decision=format.name==='position_decision';
  const single={answer:'I would keep the unpledged avKAT liquid.',basis:'Only 10 avKAT is in the wallet. The other 90 is collateral.',revisit:'Revisit if the loan is repaid.'};
  const multi={answer:'I would review the loan with the least headroom first.',basis:'A collateral fall can put it below the liquidation threshold.',
    positions:Object.fromEntries(names.map(n=>[n,'Assessment for '+n])),revisit:'Revisit after the next oracle change.'};
  const fields=decision?names.length?multi:single:{answer:'The new wallet reading is 12 avKAT.'};
  const output=JSON.stringify({...fields,kind:'none',quote:'',preference:'none',study:'none'});
  return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:output}]}]});
};
const worker=createInvestmentWorker({clock,fetcher:investorFetch(env,external)}),web=createDashboardWorker();
const bindings={INVESTOR_SERVICE:{fetch:req=>worker.fetch(req,env)}};
let cookie='';
async function call(action,params={}){
  const req=new Request(origin+'/api/agent-investor',{method:'POST',
    headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify({action,...params})});
  const res=await web.fetch(req,bindings);
  if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];
  const data=await res.json();
  assert.equal(res.status,200,action+' '+data.error);
  assert(!data.conversation?.issue,data.conversation?.issue);
  return data.conversation;
}
const ask=question=>call('ask',{id:randomUUID(),question});
try{
  await call('login',{accessKey});
  const all=await ask(review),turn=all.turns.at(-1);
  assert(turn.decision&&turn.answer.startsWith('I would review'));
  assert.equal(calls.length,1);
  assert(calls[0].text.format.strict);
  assert(calls[0].instructions.includes('current breach from a simulated one'));
  for(const n of keys)assert(turn.answer.includes('Assessment for '+n),n);
  assert.match(calls[0].input[0].content,/vbETH .*health 1\.6340/);
  reads.length=0;
  const held=await ask('Should I keep my avKAT?'),single=held.turns.at(-1);
  assert(single.decision&&!single.rangeComparison);
  assert.equal(single.answer,'I would keep the unpledged avKAT liquid.\n\nOnly 10 avKAT is in the wallet. The other 90 is collateral.\n\nRevisit if the loan is repaid.');
  assert.match(calls[1].input[0].content,/wallet 10\.0000 .*collateral 90\.0000/);
  assert(!reads.includes('/api/vault')&&!reads.includes('/api/fables'));
  holdings.holdings.avkat={amount:102,wallet_amount:12,collateral_amount:90};
  const follow=await ask('How much?');
  assert.match(calls[2].input[0].content,/wallet 12\.0000 .*collateral 90\.0000/);
  assert.equal(reads.filter(x=>x==='/api/vkat?view=holdings').length,2);
  assert.equal(follow.turns.at(-1).answer,'The new wallet reading is 12 avKAT.');
  assert.equal(follow.budget.monthlyUsd,10);
  assert.equal(follow.budget.reservedUsd,.06);
  // The provider deliberately keeps replying about the previous avKAT
  // balance. Recover only the verified value for the named Vault and time.
  const dollar=n=>'$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const vaultTurn=(await ask('What’s my Tiger Vault worth?')).turns.at(-1);
  assert(!vaultTurn.decision&&!vaultTurn.rangeComparison);
  assert(!/avKAT|loan|upper edge/i.test(vaultTurn.answer));
  assert.equal(vaultTurn.facts[0].source,'Tiger Vault');
  const loose=(await ask('And how much is liquid?')).turns.at(-1);
  assert(!/avKAT|loan|upper edge/i.test(loose.answer));
  if(saved.vault.complete){
    assert(vaultTurn.answer.includes(dollar(saved.vault.total_usd)));
    assert(loose.answer.includes(dollar(saved.vault.wallet_usd)));
  }
  datasets['/api/vault'].at=new Date(now-91000).toISOString();
  const stale=(await ask('What is my Tiger Vault balance?')).turns.at(-1);
  assert.match(stale.answer,/couldn’t verify/);
  assert.doesNotMatch(stale.answer,/\$|avKAT/);
  assert.equal(calls.length,6);
  assert(!/0x[a-f0-9]{32,}/i.test(JSON.stringify(calls)));
  assert(!JSON.stringify(calls).includes(accessKey));
  assert(!JSON.stringify(calls).includes(env.INVESTOR_OPENAI_KEY));
  console.log('Verified account review, '+keys.length+' position assessments, repayment and shock calculations, saved-only loans, wallet vs collateral and fresh follow-ups.');
}finally{fixture.close();}
