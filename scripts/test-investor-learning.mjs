// The repository's actual ledger and local SQLite. No network or model calls.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {bookView} from '../api/_core.mjs';
import {replayClosed,marketKey} from '../api/_agent-lp-replay.mjs';
import {updateJournal,recordStudy,debtObservations,JOURNAL} from '../api/_investor-learning.mjs';
import {memoryFrom} from '../api/_investor-chat.mjs';
import {updateInbox,inboxView,INBOX} from '../api/_investor-alerts.mjs';
import {AUTO_SCHEMA} from '../api/_agent-auto-state.mjs';
import {createInvestorStore} from '../api/_agent-store.mjs';
import {createAgentSQLiteFixture} from './fixtures/agent-sqlite.mjs';
import {autofillContext} from './fixtures/agent-lp-autofill.mjs';
import {runAnalyst} from '../api/_agent-analyst.mjs';
import {meterKey} from '../api/_agent-openai.mjs';

const read=name=>JSON.parse(readFileSync(new URL('../'+name+'.json',import.meta.url)));
const book=read('lpbook'),uni=read('uni-strategy');
const closed=bookView(book,{rows:[],prices:{},merkl:{},errors:{},behind:{}}).alltime.history;
const now=Math.max(...closed.map(r=>Date.parse(r.closed)),book.runs.at(-1).ts*1000,uni.events.at(-1).ts*1000);
const snapshot={tracking:{closed}},input={snapshot,book,uni,now,revision:1};
const history=replayClosed(closed,now);
const {state,view}=updateJournal(input);
const cents=n=>Number(n.toFixed(2));
assert(history.count>0);
assert.equal(view.totals.count,history.count);
assert.equal(view.totals.beat,history.beatHold);
assert.equal(view.totals.income,cents(history.incomeUsd));
assert.equal(view.totals.net,cents(history.bookNetUsd));
assert.equal(view.totals.edge,cents(history.edgeUsd));
assert.equal(view.totals.matched,0);
assert.equal(view.totals.error,null);
assert.equal(state.trades.length,Math.min(150,uni.events.filter(e=>e.trade?.verified).length));
assert(state.lp.some(x=>x.kind==='reset')&&state.lp.some(x=>x.kind==='add'));
assert(!/0x[0-9a-f]{20}/i.test(JSON.stringify(view)));
const repeated=updateJournal({...input,prior:state});
assert.deepEqual(repeated.view,view);
const outage=updateJournal({prior:state,snapshot:{},now,revision:1});
assert.deepEqual(outage.view.totals,view.totals);
assert(outage.view.missing.includes('LP Book'));
const bad=structuredClone(uni);
bad.events.find(x=>x.trade).trade.verified=false;
assert.equal(updateJournal({...input,uni:bad}).state.trades.length,0);
const last=state.lp.find(x=>x.name.includes('UNI'));
const turn={status:'answered',mode:'personal',question:'What if I open a UNI position?',at:last.at-60};
const activity=updateJournal({...input,turns:[turn]});
assert(activity.view.recent.some(x=>x.discussedAt===turn.at));
assert(!updateJournal({...input,turns:[{...turn,mode:'web'}]}).view.recent.some(x=>x.discussedAt));

// Prospective calibration. Same pool, wallet, exact ticks, no top-up, no future quote.
const eligible=closed.find(r=>{
  const p=book.positions[r.chain+':'+r.id];
  return p?.pool&&p.wallet===r.wallet_address&&p.deposits.length===1&&p.withdrawals.length===1&&
    !Object.keys(p.merkl||{}).length&&r.held_hours>2&&!r.incomplete&&r.comparison?.complete;
});
const p=book.positions[eligible.chain+':'+eligible.id],opened=Date.parse(eligible.opened);
const match=(time,delta=0)=>{
  const prior={ideas:[]};
  recordStudy(prior,{key:marketKey(p.chain,p.pool),kind:'fees',options:[{low:p.lo+delta,high:p.hi,daily:1}]},time);
  return updateJournal({...input,snapshot:{tracking:{closed:[eligible]}},prior}).view;
};
assert.equal(match(opened).totals.matched,0);
assert.equal(match(opened-86400001).totals.matched,0);
assert.equal(match(opened-1000,1).totals.matched,0);
const earlier=match(opened-1000);
assert.equal(earlier.totals.measured,1);
assert.equal(earlier.last[0].estimate,36.5);
assert.equal(earlier.totals.error,cents(earlier.last[0].actual-36.5));
assert.equal(earlier.last[0].il,eligible.comparison.il_usd);
const weekEnd=view.weekly.until;
assert.equal(new Date(weekEnd+28800000).getUTCDay(),1);
assert.equal(view.weekly.current.count,state.closes.filter(x=>x.at>=weekEnd-7*86400000&&x.at<weekEnd).length);
const t=now;
const sample=(old,shares,delta,revision=1)=>debtObservations(old,{markets:[{status:'fresh',
  ts:new Date(t+delta).toISOString(),key:'btc-usdc',raw:{borrow_shares:shares},debt_amount:1+delta}]},revision,t+delta);
let debt=sample(null,'100',0);
debt=sample(debt,'100',1000);
assert.deepEqual(debt.events,[]);
debt=sample(debt,'101',2000);
debt=sample(debt,'80',3000);
assert.deepEqual(debt.events.map(x=>x.kind),['debtDown','debtUp']);
assert.equal(sample(debt,'75',4000,2).events.length,2);
const vault=(at,amount)=>({schemaVersion:'katana-holdings-v1',head:111,head_ts:Math.floor(at/1000),kat_usd:.02,
  network:{locked:1500,kat_supply:2000,avkat_rate:1.1,locks:8,avkat_supply:100,avkat_kat:110},
  holdings:{avkat:{amount,wallet_amount:amount-90,collateral_amount:90}}});
const base=updateJournal({...input,holdings:vault(now-5000,100)});
const increased=updateJournal({...input,prior:base.state,holdings:vault(now,105)});
assert.equal(increased.state.av[0].kind,'avUp');
assert.equal(increased.state.av[0].amount,5);
assert.equal(updateJournal({...input,prior:base.state,holdings:vault(now-500000,117)}).state.av.length,0);
const quote='I prefer wider ranges.',memory={kind:'range',preference:'wider',quote};
assert.equal(memoryFrom(memory,quote+' What has worked?', '1',t).text,quote);
assert(memoryFrom({...memory,quote:'我更喜欢宽区间。'},'我更喜欢宽区间。','1',t));
for(const question of ['What if '+quote,'You wrote “'+quote+'”','Do I prefer wider ranges?','Could I do better?'])
  assert.equal(memoryFrom(memory,question,'2',t),null);
assert.equal(memoryFrom({...memory,quote:'I might sell.'},'I might sell.','3',t),null);

// A feed gap and identical 5-minute checks must not fabricate new incidents.
const reading={at:now,revision:1,risk:{gaps:[],concentration:55,loans:[{market:'btc-usdc',health:1.1,
  stressed:.935,stressBreach:true,breach:true}]},alerts:[{kind:'outside',name:'A'},{kind:'near',name:'B'},
    {kind:'decline',name:'B',before:10,after:7}]};
let inbox=updateInbox(null,reading);
assert.equal(inboxView(inbox).unread,5);
inbox.read=inbox.seq;
inbox=updateInbox(inbox,reading);
assert.equal(inboxView(inbox).unread,0);
const gap={...reading,risk:{gaps:['LP Book'],loans:[]},alerts:[]};
inbox=updateInbox(updateInbox(inbox,gap),gap);
assert.equal(inboxView(inbox).unread,1);
inbox=updateInbox(inbox,reading);
assert.equal(inboxView(inbox).unread,2);
assert.equal(inbox.items[0].previous,'missing');
assert(!inbox.items.slice(1).some(x=>x.kind==='ended'));
for(let n=0;n<80;n++)inbox=updateInbox(inbox,n%2?gap:reading);
assert.equal(inbox.items.length,60);
assert.equal(inboxView(inbox).unread,60);

const fixture=createAgentSQLiteFixture(),clock=()=>now;
try{
  await fixture.raw('CREATE TABLE investor_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, expires_at INTEGER)');
  const store=createInvestorStore(fixture.db);
  await store.set('automation:controls',{schemaVersion:AUTO_SCHEMA,enabled:true,revision:1});
  await store.set('notes:v1',[memoryFrom(memory,quote,'4',t)]);
  const context=await autofillContext(now);
  context.tracking={positions:context.lp.positions.map(row=>row.canonical),enumerationComplete:true,closed};
  const origin='https://fixture.test';
  const env={INVESTOR_LEARNING:true,AGENT_ANALYST_ENABLED:'true',AGENT_ORIGIN:origin,OPENAI_API_KEY:'fixture-private-test-key'};
  const urlMap={'/lpbook.json':book,'/uni-strategy.json':uni,'/api/vkat':vault(now,105)};
  let prompt;
  const fetcher=async(url,options)=>{
    if(url.startsWith(origin+'/'))return Response.json(urlMap[new URL(url).pathname]||{});
    assert.equal(url,'https://api.openai.com/v1/responses');
    const body=JSON.parse(options.body);
    assert(!options.body.includes(quote)&&!/0x[0-9a-f]{20}/i.test(options.body));
    prompt=JSON.parse(body.input);
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',
      text:JSON.stringify({study:'wait',caution:'costs'})}]}]});
  };
  const result=await runAnalyst({store,env,clock,context,fetcher,revision:1});
  assert.equal(result.status,'ready');
  assert.deepEqual(result.report.learning.totals,view.totals);
  assert.deepEqual(prompt.guidance.preferences,['wider']);
  assert.equal(prompt.guidance.behindHolding,view.weekly.caution);
  assert.equal((await store.get(JOURNAL)).closes.length,history.count);
  assert.equal((await store.get('investor:week:'+weekEnd)).until,weekEnd);
  assert.equal(await store.get(meterKey(now)),1);
  assert.equal(await store.get(INBOX),null);
}finally{fixture.close();}
console.log('Verified private learning and alerts, actual LP results',view.totals,'and verified UNI trades',state.trades.length);
