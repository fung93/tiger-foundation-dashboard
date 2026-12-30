// Exercise the authenticated path with no network or provider usage.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadAgentContext} from '../api/_agent-context.mjs';
import {riskReview} from '../api/_agent-opportunities.mjs';
import {investorFetch,scheduledCheck,INVESTOR_PATH} from '../api/_investor.mjs';
import {createInvestmentWorker} from '../cloudflare/worker.mjs';
import {createDashboardWorker} from '../cloudflare/web/worker.mjs';
import {createAgentSQLiteFixture} from './fixtures/agent-sqlite.mjs';
import {reviewFixtureFetcher} from './fixtures/agent-review.mjs';
import {bookView} from '../api/_core.mjs';
const origin='https://review.fixture.test',clock=Date.now,now=clock(),raw=reviewFixtureFetcher(now);
const book=JSON.parse(readFileSync(new URL('../lpbook.json',import.meta.url)));
const history=bookView(book,{rows:[],prices:{},merkl:{},errors:{},behind:{}}).alltime.history;
const db=createAgentSQLiteFixture(),reads={};
let mode='recover';
const env={INVESTOR_ORIGIN:origin,INVESTOR_DB:db.db,INVESTOR_ACCESS_KEY:'new-test-key-1234567890-abcdefgh',
  INVESTOR_START_ON_DEPLOY:'true',INVESTOR_DATA:{fetch:async req=>{
    assert.equal(req.method,'GET');
    assert(!req.headers.has('authorization')&&!req.headers.has('cookie'));
    const url=new URL(req.url),path=url.pathname;
    assert.equal(url.origin,origin);
    assert(!path.startsWith('/api/agent'));
    reads[path]=(reads[path]||0)+1;
    if(path==='/lpbook.json')return Response.json(book);
    if(path==='/api/lpbook'){
      if(mode==='recover'&&reads[path]===1)return new Response('offline',{status:503});
      const lp=await (await raw(req.url)).json();
      lp.alltime={history};
      if(mode==='sync'&&reads[path]<3)lp.health.behind.base=3-reads[path];
      if(mode==='expired')lp.generated=new Date(now-95000).toISOString();
      if(mode==='prices')lp.health.unpriced=['unknown'];
      if(mode==='position')lp.position_data=[null];
      if(mode==='down')return new Response('<!DOCTYPE html>');
      return Response.json(lp);
    }
    if(path==='/api/morpho'){
      if(mode==='loan'&&reads[path]===1)return Response.json({full:false,markets:[]});
      if(mode==='noLoan')return new Response('{}',{status:503});
      return raw(req.url);
    }
    if(path==='/api/strategy'){
      const strategy=await (await raw(req.url)).json();
      strategy.kat_usd=.01;
      return Response.json(strategy);
    }
    return new Response('{}',{status:503});
  }}};
const fetcher=investorFetch(env,()=>{throw Error('No upstream calls expected');});
assert.throws(()=>fetcher(origin+INVESTOR_PATH));
assert.throws(()=>fetcher(origin+'/api/lpbook',{method:'POST'}));
assert.throws(()=>fetcher(origin+'/private'));
const load=async name=>{
  mode=name;
  for(const key of Object.keys(reads))delete reads[key];
  return loadAgentContext({origin,fetcher,now,needs:['strategy'],review:true,tracking:true});
};
try{
  for(const name of ['recover','sync','loan']){
    const c=await load(name);
    assert.deepEqual(riskReview(c,{}, {},now).gaps,[]);
    assert.equal(reads['/api/lpbook'],name==='loan'?1:name==='sync'?3:2);
    assert.equal(reads['/api/morpho'],name==='loan'?2:1);
    assert.equal(reads['/api/strategy'],1);
    assert.equal(reads['/data.json'],undefined);
    assert.equal(reads['/history.json'],undefined);
    assert.equal(c.tracking.closed.length,Math.min(100,history.length));
  }
  for(const name of ['expired','prices','position','down','noLoan']){
    const c=await load(name);
    assert.equal(riskReview(c,{}, {},now).gate,'incomplete');
    assert.equal(c.checks[name==='noLoan'?'loans':'lp'],['down','noLoan'].includes(name)?'connection':name);
  }
  const worker=createInvestmentWorker(),site=createDashboardWorker();
  const binding={INVESTOR_SERVICE:{fetch:req=>worker.fetch(req,env)}};
  let cookie='';
  const call=async(action,params={})=>{
    const response=await site.fetch(new Request(origin+INVESTOR_PATH,{method:action?'POST':'GET',
      headers:{origin,cookie,'content-type':'application/json'},...(action?{body:JSON.stringify({action,...params})}:{})}),binding);
    if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    assert.equal(response.status,200);
    return response.json();
  };
  mode='recover';reads['/api/lpbook']=0;
  assert.equal(await scheduledCheck(env),'risk_only');
  const publicState=await call();
  assert.equal(publicState.readiness.reviewInputs,true);
  assert(!publicState.watch&&!publicState.analyst);
  await call('login',{accessKey:env.INVESTOR_ACCESS_KEY});
  const watch=(await call('status')).watch;
  assert(watch.inbox.unread>0);
  const through=watch.inbox.items[0].id;
  await call('markRead',{through});
  assert.equal((await call('badge')).unread,0);
  mode='noLoan';
  const partial=(await call('analystReview',{focus:'risk'})).analyst;
  assert.equal(partial.latest.risk.gate,'incomplete');
  assert(partial.latest.comparisons.length>0&&partial.latest.comparisons.every(row=>row.week>0));
  assert.equal(partial.latest.picks.length,0);
  assert.equal(partial.latest.index,-1);
  assert.equal(partial.latest.performance.active,0);
  assert.equal(partial.budget.reservedUsd,0);
  mode='recover';reads['/api/lpbook']=0;
  const complete=(await call('analystReview',{focus:'balanced'})).analyst.latest;
  assert(complete.current&&complete.picks.length>0);
  assert.equal(complete.comparisons.length,0);
  assert.equal(complete.checks.lpReads,2);
  assert.equal(complete.checks.loanReads,1);
  assert.deepEqual(complete.risk.gaps,[]);
  console.log('Verified signed-in review, scoped retries, fresh selection, market-only fallback, private read receipts and '+complete.history.count+' LP closes.');
}finally{db.close();}
