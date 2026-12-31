// Exercise release assets, cold Workers and the real SQL against a local copy
// of the ledger. Only the chain responses and the clock are simulated.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createAgentSQLiteFixture } from './fixtures/agent-sqlite.mjs';
import { createDashboardWorker } from '../cloudflare/web/worker.mjs';
import { createInvestmentWorker } from '../cloudflare/worker.mjs';
import { refreshLpSnapshot } from '../cloudflare/web/lp-snapshot.mjs';
import { LP_STORE } from '../cloudflare/lp-store.mjs';
import { lpBookHealth } from './lpbook-health.mjs';
import { publicReadStats } from '../api/_read-context.mjs';

const source = JSON.parse(readFileSync(new URL('../lpbook.json',import.meta.url)));
// Start the precedence test from a complete export, including during a wallet switch.
source.runs.at(-1).behind={base:0,katana:0,robinhood:0};
let seed = source, now = source.runs.at(-1).ts*1000 + 6*3600000;
const realClock = Date.now, db = createAgentSQLiteFixture(), origin='https://dashboard.test';
const privateWorker = createInvestmentWorker(), requests = [];
const env = {
  ASSETS:{fetch:async req=> {
    if (new URL(req.url).pathname==='/lpbook.json') assert(!req.headers.get('cookie'));
    return new URL(req.url).pathname==='/lpbook.json'?Response.json(seed):new Response(null,{status:404});
  }},
  INVESTOR_SERVICE:{fetch:req=>{
    assert.equal(req.url,LP_STORE);
    assert(!req.headers.has('cookie'));
    requests.push(req.method);
    return privateWorker.fetch(req,{INVESTOR_DB:db.db,INVESTOR_ORIGIN:origin});
  }}
};
const req=(path='/lpbook.json',method='GET')=>new Request(origin+path,{method,headers:{cookie:'private','x-lp-job':'1'}});
const get=()=>createDashboardWorker().fetch(req(),env);
const advance = async (old,opts) => {
  assert(opts.ranges===true && opts.persistRollovers && opts.maxWindows===1);
  assert(publicReadStats().limit<=44);
  const book=structuredClone(old);
  for(const k in book.last_block)book.last_block[k]++;
  return {book,behind:{base:0,katana:0,robinhood:0},errors:{},merkl:opts.merkl};
};
const live=async book=>({rows:Object.fromEntries(Object.values(book.positions).filter(p=>p.status==='open')
  .map(p=>[p.key,{liquidity_usd:1000,fees:{}}])),errors:{}});
const tick=(extra={})=>refreshLpSnapshot(env,{advance,rewards:async()=>({}),rows:live,check:async()=>{},...extra});
try {
  Date.now=()=>now;
  assert.equal((await get()).headers.get('x-lp-snapshot'),'repository');
  assert.equal(lpBookHealth(await (await get()).json()).ok,false);
  assert.equal(await tick({advance:async(...args)=>({...await advance(...args),behind:{base:1,katana:0,robinhood:0}})}),'recovering');
  assert.deepEqual(await (await get()).json(),source);
  assert.equal(await tick({rows:async()=>({rows:{},errors:{base:'timeout'}})}),'recovering');
  assert.equal(await tick({check:async()=>{throw Error('frozen head');}}),'recovering');
  assert.equal(await tick({rewards:async()=>({error:true})}),'waiting for rewards');
  assert.deepEqual(await (await get()).json(),source);
  assert.equal(await tick(),'published');
  const fresh=await (await get()).json();
  assert(lpBookHealth(fresh).ok);
  assert.equal(fresh.last_block.base,source.last_block.base+4);
  assert.equal(fresh.fee_series.length,source.fee_series.length+1);
  assert.equal(await tick({advance:()=>assert.fail('already fresh')}),'current');
  assert.equal((await get()).headers.get('x-lp-snapshot'),'cloudflare');
  assert.equal(Number((await get()).headers.get('x-lp-automatic-at')),fresh.runs.at(-1).ts);
  seed={...source,wallets:[source.wallets[0],'0x'+'3'.repeat(40)]};
  assert.equal((await get()).headers.get('x-lp-snapshot'),'repository','Changing the Vault retires the cached LP snapshot');
  seed={...source,events:[...source.events,{t:'correction'}]};
  assert.deepEqual(await (await get()).json(),seed,'A corrected repository snapshot supersedes the prior replay, even at the same timestamp');
  seed=source;
  const handler=async (r,res)=>res.json(await (await r.snapshotFetch(origin+'/lpbook.json')).json());
  const cold=createDashboardWorker({handlers:new Map([['/api/lpbook',handler]])});
  assert.deepEqual(await (await cold.fetch(req('/api/lpbook'),env)).json(),fresh);
  const n=requests.length;
  assert.equal((await cold.fetch(req('/lpbook.json','PUT'),env)).status,405);
  assert.equal((await cold.fetch(req('/lp-book','PUT'),env)).status,404);
  assert.equal(requests.length,n);
  assert.equal((await privateWorker.fetch(req('/lp-book','PUT'),{INVESTOR_DB:db.db})).status,410);
  now+=30*60000;
  assert.equal(await tick({advance:async(...args)=>({...await advance(...args),errors:{base:'rate limit'}})}),'recovering');
  assert.deepEqual(await (await get()).json(),fresh);
  let release,started;
  const ready=new Promise(r=>{started=r;});
  const late=tick({advance:async(...args)=>{started();await new Promise(r=>{release=r;});return advance(...args);}});
  await ready;
  assert.equal(await tick(),'published');
  release();
  assert.equal(await late,'superseded');
  const latest=await (await get()).json();
  assert(latest.runs.at(-1).ts>fresh.runs.at(-1).ts);
  seed=structuredClone(source);
  seed.runs.at(-1).ts=now/1000+1;
  seed.runs.at(-1).behind.base=5;
  assert.deepEqual(await (await get()).json(),latest);
  seed.runs.at(-1).behind.base=0;
  assert.deepEqual(await (await get()).json(),seed);
  now+=40*60000;
  assert.equal(await tick(),'published');
  assert.equal((await (await get()).json()).last_block.base,seed.last_block.base+1);
  env.INVESTOR_SERVICE.fetch=async()=>{throw Error('outage');};
  assert.deepEqual(await (await get()).json(),seed);
  console.log('Whole-ledger catch-up, honest failure dates, D1 races, release handoff and private routing passed.');
} finally {Date.now=realClock;db.close();}
