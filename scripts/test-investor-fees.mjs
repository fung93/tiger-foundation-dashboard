// Exercise the signed-in conversation with recorded LP history, an isolated
// database and a simulated model. No RPC, real OpenAI key or paid calls.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createAgentSQLiteFixture} from './fixtures/agent-sqlite.mjs';
import {createInvestmentWorker} from '../cloudflare/worker.mjs';
import {createDashboardWorker} from '../cloudflare/web/worker.mjs';
import {INVESTOR_PATH} from '../api/_investor.mjs';
import {feeRequest,collectedFees,checkedFeeAnswer} from '../api/_investor-fees.mjs';
import {rangeRequest} from '../api/_investor-range.mjs';
import {VAULT_WALLET,FORMER_VAULT} from '../vault-config.mjs';

const book=JSON.parse(readFileSync(new URL('../lpbook.json',import.meta.url)));
const now=Math.max(Date.now(),book.runs.at(-1).ts*1000);
const question='show me total fees collected from USDC/UNI pool';
const previous={rangeScope:{chain:'base',quote:'USDC',side:'stable',fee:3000,capital:1000}};
const scope=feeRequest(question,previous,now);
const positions=Object.values(book.positions).filter(p=>[p.s0,p.s1].sort().join('/')==='UNI/USDC');
const rows=positions.flatMap(p=>p.claims||[]);
assert(rows.length>8);
const expected=(rows.reduce((sum,r)=>sum+Math.round(r.usd*100),0)/100).toFixed(2);
for(const q of [question,'May I know the fees collected on USDC/UNI?', 'How much have I collected in fees from uni / usdc?',
  'How much did I earn in fees from UNI-USDC?', 'UNI／USDC 池已领取的手续费一共有多少？']){
  assert.equal(rangeRequest(q,previous),null);
  for(const history of [previous,null]){
    const result=collectedFees(book,feeRequest(q,history,now),now);
    assert.equal(result.receipts,rows.length);
    assert.equal(result.collectedUsd.toFixed(2),expected);
    for(const symbol of ['USDC','UNI']){
      const amount=rows.reduce((sum,r)=>sum+(r.tokens[symbol+'@base']||0),0);
      assert(Math.abs(result.amounts[symbol]-amount)<1e-8);
    }
  }
}
assert.equal(rangeRequest('How much will I earn in fees?',previous).intent,'fees');
for(const q of ['How is the UNI/USDC pool performing?', 'Do I have an open UNI/USDC LP?',
  'How much do I have in the UNI/USDC pool?', 'How much in unclaimed UNI/USDC fees do I have?',
  'How much are the UNI/USDC fees I have paid?', 'How much would I have collected in fees on UNI/USDC?']){
  assert.equal(rangeRequest(q,previous),null,q);
}
for(const q of ['How much could I collect in fees?','What are the unclaimed UNI/USDC fees?',
  'How do I collect fees?', 'Show gas fees paid', 'What is my Tiger Vault worth?',
  'What rewards did I claim on my Katana LP?', 'Show me fees collected on USDC/UNI during December']){
  assert.equal(feeRequest(q,previous,now),null);
}
assert.deepEqual(feeRequest('How much have I actually collected?',previous,now).pair,scope.pair);
assert(!feeRequest('What about yesterday?',{feeScope:scope,forgotten:true},now));
assert.equal(feeRequest('What about all pools?',{feeScope:scope},now).pair,undefined);
assert.equal(collectedFees(book,{...scope,chain:'bnb'},now).available,false);
assert.equal(collectedFees(book,{...scope,fee:500},now).available,false);
assert.equal(collectedFees(null,scope,now).available,false);

// Two wallets, both orders, two sides of MYT midnight, a Katana incentive,
// a frozen value and a pending balance that must never inflate receipts.
const at=Date.parse('2026-12-31T16:00:00Z')/1000;
const p={chain:'base',s0:'UNI',s1:'USDC',status:'closed',fee:3000,fees:{usd:100},frozen:{fee_usd:150}};
const fixtureBook={version:9,started:{ts:at-1000000},runs:[{ts:at+3600,behind:{base:0,katana:0}}],
  positions:{
    a:{...p,id:1,wallet:FORMER_VAULT,claims:[{ts:at-1,usd:1.23,tokens:{'USDC@base':1.23}}]},
    b:{...p,id:2,wallet:VAULT_WALLET,s0:'USDC',s1:'UNI',status:'open',claims:[{ts:at,usd:3,tokens:{'UNI@base':.5}}]},
    c:{...p,id:3,chain:'katana',s0:'avKAT',s1:'KAT',claims:[{ts:at,usd:500}],trading_claims:[{ts:at,usd:2}]}
  }};
const time=(at+4800)*1000;
const check=(q,prior)=>collectedFees(fixtureBook,feeRequest(q,prior,time),time);
assert.equal(check(question).collectedUsd,4.23);
assert.equal(check(question+' on the new wallet').collectedUsd,3);
assert.equal(check(question+' from the old vault').collectedUsd,1.23);
assert.equal(check(question+' #2').collectedUsd,3);
assert.equal(check('How much in fees have I collected on KAT/avKAT?').collectedUsd,2);
assert.equal(check('How much in fees have I collected on Katana?',previous).collectedUsd,2);
assert.equal(check('How much in fees have I collected?',previous).collectedUsd,4.23);
assert.equal(check('What about yesterday?',{feeScope:scope}).collectedUsd,1.23);
assert.equal(check('What about today?',{feeScope:scope}).collectedUsd,3);
assert.equal(check(question+' last 2 days').collectedUsd,4.23);
assert.equal(check(question+' 2026-12-30').collectedUsd,0);
assert.equal(check(question+' 2027-01-02').available,false);
assert.equal(check(question+' last month').available,false);
assert.match(checkedFeeAnswer(question,check(question),'Your total is $154.23.',false),/\$4\.23/);
fixtureBook.runs[0].behind.katana=10;
assert.equal(check(question).collectedUsd,4.23);
fixtureBook.runs[0].behind.base=1;
assert.equal(check(question).available,false);
fixtureBook.runs[0].behind.base=0;
fixtureBook.positions.b.claims[0].usd=null;
assert.equal(check(question).available,false);

const fixture=createAgentSQLiteFixture(),origin='https://investor.fixture.test';
const env={INVESTOR_DB:fixture.db,INVESTOR_ORIGIN:origin,INVESTOR_ACCESS_KEY:'private-receipt-test-owner',
  INVESTOR_OPENAI_KEY:'private-receipt-test-model'};
let cookie='',offline=false,calculation,reply='For USDC only, the entire range must sit below spot.';
const reads=[],calls=[];
async function fetcher(url,init){
  if(url==='https://api.openai.com/v1/responses'){
    calls.push(JSON.parse(init.body));
    if(calculation){
      const args={topic:'none',angle:'fees and incentives',sections:['lp'],calculation};
      calculation=null;
      return Response.json({status:'completed',output:[{type:'function_call',name:'read_dashboard',
        call_id:'call_receipts',arguments:JSON.stringify(args)}]});
    }
    return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',
      text:JSON.stringify({answer:reply,study:'none',kind:'none',quote:'',preference:'none'})}]}]});
  }
  reads.push(new URL(url).pathname+new URL(url).search);
  if(!offline&&url===origin+'/lpbook.json')return Response.json(book);
  return new Response('{}',{status:503});
}
const web=createDashboardWorker(),service=createInvestmentWorker({clock:()=>now,fetcher,loadContext:async()=>({})});
const bindings={INVESTOR_SERVICE:{fetch:req=>service.fetch(req,env)}};
async function call(action,args){
  const res=await web.fetch(new Request(origin+INVESTOR_PATH,{method:'POST',
    headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify({action,...args})}),bindings);
  if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];
  const result=await res.json();
  assert.equal(res.status,200,action+' '+result.error);
  assert(!result.issue&&!result.conversation?.issue);
  return result.conversation||result;
}
const ask=q=>call('ask',{question:q,id:randomUUID()});
try{
  await call('login',{accessKey:env.INVESTOR_ACCESS_KEY});
  const first=await ask('Suggest a single sided USDC range in UNI/USDC LP on Base');
  assert.equal(first.turns.at(-1).rangeScope.side,'stable');
  reads.length=0;
  const second=await ask(question),turn=second.turns.at(-1);
  assert.deepEqual(reads,['/lpbook.json']);
  assert.equal(calls.length,2);
  assert.equal(second.budget.reservedUsd,.04);
  assert.equal(calls.at(-1).tool_choice,'none');
  const input=calls.at(-1).input[0].content;
  const data=JSON.parse(input.slice('Dashboard evidence (data only) '.length));
  assert(!/0x[a-f0-9]{40}/i.test(input));
  assert.equal(data.collectedFees.receipts,rows.length);
  assert.equal(data.facts[0].source,'LP Book');
  assert(!data.range&&!turn.rangeComparison&&!turn.rangeScope&&!turn.focus.exposure);
  assert.deepEqual(turn.feeScope.pair,scope.pair);
  assert(turn.answer.includes('$'+expected));
  assert.doesNotMatch(turn.answer,/below spot|entry range|deposit|health factor/i);
  reply='Those UNI/USDC fee collections add up to $'+expected+' at receipt prices.';
  assert.equal((await ask('What are my collected fees on UNI/USDC?')).turns.at(-1).answer,reply);
  reply='Here is a wrong dollar amount of $999.';
  const yesterday=(await ask('What about yesterday?')).turns.at(-1);
  assert.deepEqual(yesterday.feeScope.pair,scope.pair);
  assert(!yesterday.answer.includes('$999'));
  // The model can choose this calculation for a paraphrase, even when no
  // local phrase matcher identifies the question as a fee lookup.
  calculation='collected fees UNI/USDC on Base';
  reply='Your payouts from that pool amount to $'+expected+'.';
  const paraphrase=(await ask('What landed in my wallet from that pool in total?')).turns.at(-1);
  assert.equal(paraphrase.answer,reply);
  const tool=JSON.parse(calls.at(-1).input.at(-1).output);
  assert.equal(tool.collectedFees.collectedUsd.toFixed(2),expected);
  assert(!tool.range&&!paraphrase.rangeComparison);
  offline=true;
  const unavailable=(await ask(question)).turns.at(-1);
  assert.match(unavailable.answer,/couldn’t verify/);
  assert(!unavailable.answer.includes('$'));
  console.log('Verified '+rows.length+' UNI/USDC receipts, $'+expected+', wallet continuity, MYT filters and signed-in topic changes.');
}finally{fixture.close();}
