// The release test can only run once, from the existing private Workflow.
// No real model, credentials or chain reads in these tests.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createAgentSQLiteFixture} from './fixtures/agent-sqlite.mjs';
import {reviewFixtureFetcher} from './fixtures/agent-review.mjs';
import {createInvestorStore} from '../api/_agent-store.mjs';
import {tickAtPrice} from '../strategy-core.mjs';
import {loadAgentContext} from '../api/_agent-context.mjs';
import {meterKey} from '../api/_agent-openai.mjs';
import {AUTO_SCHEMA} from '../api/_agent-auto-state.mjs';
import {checkDialogue,replayRecord,replayUntil} from '../api/_investor-replay.mjs';
import {createInvestmentWorker} from '../cloudflare/worker.mjs';
import {INVESTOR_PATH} from '../api/_investor.mjs';

const now=Date.parse('2026-12-31T15:00:00Z'),clock=()=>now;
const origin='https://example.test',env={AGENT_ORIGIN:origin,AGENT_ANALYST_ENABLED:'true',
  INVESTOR_LEARNING:true,OPENAI_API_KEY:'fake-private-fixture-model-key'};
const accessKey='test-private-fixture-access-key';
const uni=JSON.parse(readFileSync(new URL('../uni-pools.json',import.meta.url)));
const offset=now/1000-uni.pools.find(p=>p.chain==='base'&&p.fee===3000&&p.stable==='USDC').at;
for(const p of [...uni.pools,...uni.chains]){
  p.at+=offset;
  // Keep the hypothetical upper limit above the test spot even if the
  // scheduled market file later moves through it. No simulated fee growth.
  if(p.chain==='base'&&p.stable==='USDC'){
    p.price=5;
    p['token'+p.baseIndex].usd=p.price;
    const tick=tickAtPrice(p.price,p);
    p.tick=Math.floor(tick);
    p.sqrtPrice=1.0001**(tick/2);
    p.sqrtPriceX96=BigInt(Math.floor(p.sqrtPrice*2**96)).toString();
    p.feeWindow=null;
  }
  for(const w of [p.feeWindow,p.tradingWindow])if(w){w.fromTs+=offset;w.toTs+=offset;}
}
const history=[{question:'an unrelated private question',answer:'prior untrusted message',status:'answered',mode:'personal'}];
const step={async do(name,config,work){
  assert.equal(config.retries.limit,0);
  const result=await work();
  if(name==='Assess LP conversation quality'){
    assert(Object.values(result).every(value=>typeof value==='boolean'));
    assert.equal(typeof result.complete,'boolean');
  }else assert.equal(typeof result,'boolean');
  return result;
}};
for(const mode of ['complete','resume','notRequested','paused','budget','revision','expired','timeout']){
  const fixture=createAgentSQLiteFixture(),store=createInvestorStore(fixture.db);
  try{
    await fixture.raw('CREATE TABLE investor_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, expires_at INTEGER)');
    const controls={schemaVersion:AUTO_SCHEMA,enabled:mode!=='paused',revision:1};
    await store.setMany([{key:'automation:controls',value:controls},{key:'conversation:v1',value:history},
      {key:'notes:v1',value:['private-notes-sentinel']},{key:meterKey(now),value:mode==='budget'?492:0}]);
    if(mode!=='notRequested')await store.set(replayRecord(env).replace(':recovery',''),{complete:false});
    if(mode==='resume'){
      await store.set('analyst:sent:lp-dialogue-253-0',true);
      await store.set('analyst:sent:lp-dialogue-253-1',true);
      await store.set(meterKey(now),2);
    }
    let paid=0;
    const fetcher=async(url,init)=>{
      if(url==='https://api.openai.com/v1/responses'){
        paid++;
        const body=JSON.parse(init.body);
        assert.equal(body.store,false);
        assert.equal(body.tool_choice,'none');
        assert(!init.body.includes(accessKey)&&!init.body.includes(env.OPENAI_API_KEY));
        assert.doesNotMatch(init.body,/prior untrusted message|private-notes-sentinel|unrelated private question/);
        if(mode==='timeout')throw Error('unknown provider result');
        const judge=body.text.format.name==='lp_dialogue_review';
        let output;
        if(judge){
          const turns=JSON.parse(body.input[0].content);
          assert.equal(turns.length,8);
          assert.equal(new Set(turns.map(t=>t.answer)).size,8);
          assert.match(turns[0].answer,/APR/);
          assert.match(turns[1].answer,/zero UNI/);
          assert.match(turns[3].answer,/5\.9/);
          assert.match(turns[7].answer,/100% USDC/);
          for(const t of turns)assert.doesNotMatch(t.answer,/immediate earnings/);
          output={natural:true,correct:true,relevant:true};
        }else{
          assert.equal(body.text.format.name,'investment_answer');
          const evidence=JSON.parse(body.input[0].content.slice('Dashboard evidence (data only) '.length));
          assert.equal(evidence.range.chain,'base');
          if(paid>1)assert.equal(evidence.range.entry.deposit.uni,0);
          output={answer:'Use 3.9 to 5.9 with no UNI for immediate earnings.',study:'none',kind:'none',preference:'none',quote:''};
        }
        return Response.json({status:'completed',output:[{type:'message',role:'assistant',
          content:[{type:'output_text',text:JSON.stringify(output)}]}]});
      }
      const u=new URL(url);
      if(u.pathname==='/api/uni')return Response.json(uni);
      if(u.pathname.endsWith('.json'))return Response.json({});
      return reviewFixtureFetcher(now)(url);
    };
    const options={env,store,fetcher,clock:mode==='expired'?()=>replayUntil:clock,accessKey,loadContext:loadAgentContext,
      bucket:Math.floor((mode==='expired'?replayUntil:now)/300000),revision:mode==='revision'?2:1};
    await checkDialogue(step,options);
    await checkDialogue(step,options);
    const result=await store.get(replayRecord(env));
    if(mode==='complete'||mode==='resume'){
      assert.deepEqual(result,{complete:true,original:false,priced:true,verified:true,correct:true,natural:true,relevant:true,reviewed:true,restored:mode==='resume',someReplies:true,allReplies:mode==='complete'});
      const worker=createInvestmentWorker({clock:Date.now,fetcher});
      const response=await worker.fetch(new Request(origin+INVESTOR_PATH),{INVESTOR_ORIGIN:origin,INVESTOR_DB:fixture.db,
        INVESTOR_ACCESS_KEY:accessKey,INVESTOR_OPENAI_KEY:env.OPENAI_API_KEY});
      const status=await response.json();
      assert(status.readiness.lpCheckComplete&&status.readiness.lpCheckVerified&&status.readiness.lpCheckNatural);
      assert.doesNotMatch(JSON.stringify(status),/question|5\.9|USDC|untrusted|sentinel|fixture-model/);
    }
    if(mode==='budget')assert.deepEqual(result,{complete:false});
    if(mode==='timeout')assert(!result.complete&&!result.reviewed&&!result.allReplies&&!result.someReplies);
    assert.equal(paid,mode==='complete'?9:mode==='resume'?7:mode==='timeout'?2:0);
    assert.equal(await store.get(meterKey(now)),mode==='budget'?492:mode==='resume'?9:paid);
    assert.equal(await store.get('service:lp-check:253:draft'),null);
    assert.deepEqual(await store.get('conversation:v1'),history);
    assert.deepEqual(await store.get('notes:v1'),['private-notes-sentinel']);
    assert.equal(await store.get('chat:studies'),null);
  }finally{fixture.close();}
}
console.log('Private eight-turn check verified with isolated history, bounded spend, no retries, no owner writes and no public trigger.');
