// The public check only observes a private scheduled result. No outbound traffic.
import assert from 'node:assert/strict';
import {createAgentSQLiteFixture} from './fixtures/agent-sqlite.mjs';
import {createInvestorStore} from '../api/_agent-store.mjs';
import {createInvestmentWorker} from '../cloudflare/worker.mjs';
import {scheduledReview,scheduledCheck,INVESTOR_PATH} from '../api/_investor.mjs';
import {meterKey} from '../api/_agent-openai.mjs';
import {verifyChatRelease} from './verify-cloudflare.mjs';

const origin='https://example.test';
for(const kind of ['good','denied','mismatch','paused','budget','missing']){
  // SQLite also checks real elapsed time. Start each independent scenario
  // at its own wall time so earlier scenarios cannot expire its locks.
  const now=Date.now(),clock=()=>now;
  const db=createAgentSQLiteFixture();
  try{
    let paid=0,params;
    const env={INVESTOR_ORIGIN:origin,INVESTOR_DB:db.db,INVESTOR_START_ON_DEPLOY:'true',
      INVESTOR_REVIEWS:{create:async item=>{params=item.params;}},
      INVESTOR_ACCESS_KEY:'private-test-owner-123456789',
      INVESTOR_OPENAI_KEY:kind==='missing'?undefined:'private-test-key-123456'};
    const opts={clock,loadContext:async()=>{throw Error('No wallet data');},fetcher:async (url,init)=>{
      assert.equal(url,'https://api.openai.com/v1/responses');
      assert.equal(init.redirect,'manual');
      const body=JSON.parse(init.body);
      assert(!body.store);
      assert.equal(body.input.length,1);
      assert.match(body.input[0].content,/^[a-f0-9]{16}$/);
      assert(!init.body.includes(env.INVESTOR_ACCESS_KEY));
      assert.equal(body.tools[0].name,'read_dashboard');
      assert.equal(init.headers.authorization,'Bearer '+env.INVESTOR_OPENAI_KEY);
      paid++;
      if(kind==='denied')return new Response('never expose this message',{status:403});
      return Response.json({status:'completed',output:[{type:'message',role:'assistant',
        content:[{type:'output_text',text:kind==='mismatch'?'different':body.input[0].content}]}]});
    }};
    const service=createInvestmentWorker(opts),store=createInvestorStore(db.db,{now:clock});
    const fetcher=async url=>{
      const path=new URL(url).pathname;
      if(path==='/agent.html')return new Response('<div id="chatPanel"></div><button id="bell"></button><div id="notifications"></div>agent.js?v=252');
      if(path==='/investor-chat.mjs')return new Response('export function installChat(){}');
      return service.fetch(new Request(url),env);
    };
    const status=async()=> (await (await fetcher(origin+INVESTOR_PATH)).json()).readiness;
    assert.equal(await scheduledCheck(env,opts),'queued');
    assert.equal((await status()).openaiVerified,null);
    assert.equal(paid,0);
    if(kind==='paused')await store.set('automation:controls',{...(await store.get('automation:controls')),enabled:false});
    if(kind==='budget')await store.set(meterKey(now),500);
    await store.set('analyst:schedule',{slot:Math.floor(now/14400000),daily:new Date(now+28800000).toISOString().slice(0,10)});
    await scheduledReview(env,params,opts);
    await scheduledReview(env,params,opts);
    const result=await verifyChatRelease({origin,fetcher,attempts:1});
    const called=['good','denied','mismatch'].includes(kind);
    assert.equal(paid,called?1:0);
    assert(result.ok&&result.groundedChat&&result.focusedChat&&result.singleSidedLP&&result.lpRangeComparisons&&result.defiDecisions&&result.lpRangeChoice&&result.automaticLearning&&result.notifications);
    assert.equal(result.openaiVerified,['missing','paused'].includes(kind)?null:kind==='good');
    assert.equal(await store.get('conversation:v1'),null);
    if(called)assert.equal(await store.get(meterKey(now)),1);
    env.INVESTOR_OPENAI_KEY='changed-fixture-credential';
    assert.equal((await status()).openaiVerified,null);
    assert.equal(paid,called?1:0);
  }finally{db.close();}
}
console.log('One-time chat connection probe, challenge, key rotation, budget, pause and public isolation passed.');
