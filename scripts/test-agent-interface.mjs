// Exercise the published client using a minimal DOM and a closed, simulated service.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const html = read('agent.html');
assert.doesNotMatch(html,/id="starters"|value="local"/);
const element = () => ({
  textContent: '', disabled: false, hidden: false, dataset: {}, value: '', options: [{},{},{},{}],
  children: [], append(...items) { this.children.push(...items); },
  replaceChildren(...items) { this.children = items; this.textContent = ''; },
  listeners: {}, querySelector() { return {}; }, setAttribute() {},
  addEventListener(key, fn) { this.listeners[key] = fn; }, classList: { toggle() {} },
});
const nodes = Object.fromEntries(Array.from(html.matchAll(/ id="([^"]+)"/g), match => [match[1], element()]));
const document = { ...element(), createElement:element, getElementById(id) {
  assert.ok(nodes[id], 'Missing element ' + id); return nodes[id];
}, documentElement:{lang:'en'} };
const window = element();
let enabled = false, authenticated = false, count = 0, finishReview;
const calls = [];
let readThrough = 0;
const inbox = () => ({items:[{id:1,kind:'missing',name:'LP Book',at:Date.now()}],unread:readThrough?0:1,read:readThrough});
const fetch = async (path, opts) => {
  assert.ok(path.startsWith('/api/agent-investor'));
  assert.equal(opts.cache,'no-store');
  const { action } = JSON.parse(opts.body || '{}');
  calls.push(action);
  if (action === 'login') authenticated = true;
  if (action === 'logout') authenticated = false;
  if (action === 'tracking') enabled = true;
  if (action === 'markRead') {
    readThrough = JSON.parse(opts.body).through;
    return {ok:true,status:200,json:async()=>({inbox:inbox()})};
  }
  if (action === 'analystReview') {
    count++;
    await new Promise(resolve => { finishReview = resolve; });
  }
  if (action==='ask') {
    assert.equal(JSON.parse(opts.body).question,'Private draft');
    return {ok:true,status:200,json:async()=>({conversation:{turns:[],notes:[],configured:true,issue:'limited'}})};
  }
  const answer = action==='conversation' ? {conversation:{turns:[],notes:[],configured:true,budget:{reservedUsd:0,monthlyUsd:10}}}
    : action?.startsWith('analyst')
    ? { analyst:{enabled:true,configured:true,paused:!enabled,budget:{reservedUsd:0,monthlyUsd:10}} }
    : { authenticated,configured:true,watch:{inbox:inbox(),controls:{revision:1,enabled},monitor:true,reading:null} };
  return {ok:true,status:200,json:async()=>answer};
};
const source = read('agent-analyst.mjs').replace('export function','function') + '\n' +
  read('investor-chat.mjs').replace('export function','function') + '\n' +
  read('agent.js').replace(/^import .*$/gm,'');
vm.runInNewContext(source,{document,window,fetch,AbortSignal,requestAnimationFrame:fn=>setImmediate(fn),crypto:{randomUUID:()=>"test-id"},setTimeout:()=>0,clearTimeout:()=>{}});
const settle = () => new Promise(resolve=>setImmediate(resolve));
await settle();
assert.ok(!nodes.login.hidden && nodes.workspace.hidden);
nodes.investorKey.value = 'fixture';
nodes.login.listeners.submit({preventDefault(){}});
await settle();
assert.ok(!nodes.workspace.hidden && nodes.analystRun.disabled && !nodes.investorKey.value);
assert.equal(count,0);
assert(!nodes.chatPanel.hidden && nodes.agentAnalyst.hidden && !nodes.learningPanel && nodes.riskPanel.hidden);
assert.equal(nodes.unread.textContent,'1');
document.hidden=true;
nodes.bell.onclick();
await settle();
assert.equal(readThrough,0);
document.hidden=false;
document.listeners.visibilitychange();
await settle();
await settle();
assert.equal(readThrough,1);
assert.ok(nodes.unread.hidden && nodes.markRead.hidden);
nodes.tabChat.onclick();
nodes.question.value='Private draft';
nodes.answerMode.value='web';
nodes.answerMode.onchange();
assert.equal(nodes.question.value,'');
nodes.answerMode.value='personal';
nodes.answerMode.onchange();
assert.equal(nodes.question.value,'Private draft');
const sending=nodes.askForm.listeners.submit({preventDefault(){}});
assert(nodes.sendQuestion.disabled && nodes.thread.children.length===1);
await sending;
assert.equal(nodes.question.value,'Private draft');
assert.equal(nodes.thread.children.length,0);
assert.match(nodes.chatNotice.textContent,/usage limit/);
nodes.tabRisk.onclick();
assert(!nodes.riskPanel.hidden && nodes.chatPanel.hidden);
await nodes.tracking.onclick();
await settle();
assert.equal(nodes.analystRun.disabled,false);
assert.equal(count,0);
const pending = nodes.analystRun.listeners.click();
await settle();
assert.equal(count,1);
await nodes.signOut.onclick();
finishReview();
await pending;
assert.ok(nodes.workspace.hidden && !nodes.login.hidden && !nodes.analystBudget.textContent);
assert.ok(!nodes.latest.children.length && !nodes.analystReport.children.length);
assert.ok(!nodes.question.value && !nodes.thread.children.length);
assert.deepEqual(calls,[undefined,'status','login','status','analystStatus','conversation','markRead','ask','tracking','analystStatus','conversation','analystReview','logout']);
console.log('Fresh login, opt-in, explicit review and logout during a pending request passed.');
