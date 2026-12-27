// Exercise the deployed module with a controlled network, cache and timers.
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
const ts=Math.floor(Date.now()/1000);
const reading=(head,head_ts,amount=3)=>({
 schemaVersion:'katana-holdings-v1',head,head_ts,kat_usd:.01,
 network:{locked:50000,locks:100,kat_supply:100000,avkat_supply:2000,avkat_kat:2500,avkat_rate:1.25,avkat_rate_7d:null},
 holdings:{avkat:{amount,wallet_amount:amount-1,collateral_amount:1}}
});
const html=()=>new Response('<!DOCTYPE html><html>Gateway diagnostic</html>',{headers:{'content-type':'text/html'}});
const nodes=new Map(),events={},timers=new Map(),polls=new Map(),calls=[],answers=[];
class Element{
 textContent='';dataset={};classList={toggle(){}};parts={};
 append(...nodes){for(const node of nodes)this.textContent+=node.textContent;}
 replaceChildren(){this.textContent='';}
 querySelector(key){return this.parts[key]??=new Element();}
}
function element(id){
 if(!nodes.has(id))nodes.set(id,new Element());
 return nodes.get(id);
}
const listen=(k,f)=>events[k]=f;
globalThis.window={addEventListener:listen};
globalThis.document={hidden:false,getElementById:element,createElement:()=>new Element(),createTextNode:textContent=>({textContent}),addEventListener:listen};
element('network').children=[new Element(),new Element(),new Element()];
element('personalAvkat').children=[new Element()];
const status=()=>element('vkatStamp').dataset.state;
const shown=()=>element('personalAvkat').children[0].querySelector('.overview-value').textContent;
const message=()=>element('vkatHealth').textContent;
let saved=JSON.stringify({t:ts,v:reading(100,ts-72*3600,7)}),writes=0;
globalThis.localStorage={getItem(){return saved;},setItem(key,data){assert.equal(key,'tf_vkat_holdings_v1');saved=data;writes++;}};
globalThis.setInterval=(fn,ms)=>polls.set(ms,fn);
globalThis.setTimeout=(fn,ms)=>{timers.set(ms,fn);return ms;};
globalThis.clearTimeout=id=>timers.delete(id);
globalThis.fetch=async(url,options)=>{
 calls.push({url,options});assert.ok(answers.length,'unexpected request');return answers.shift();
};
async function fire(ms,response){
 const fn=timers.get(ms);assert.ok(fn,'expected retry after '+ms);timers.delete(ms);answers.push(response);
 await fn();await settle();
}
async function refresh(response){
 answers.push(response);events.online();await settle();
}
answers.push(html());await import('../vkat.js');await settle();
assert.equal(calls.length,1);
assert.equal(calls[0].options.cache,'no-store');assert.equal(calls[0].options.redirect,'error');
assert.equal(element('avkatUsd').textContent,'$0.09');assert.equal(shown(),'7.00 avKAT');assert.equal(status(),'stale');assert.equal(writes,0);
assert.match(message(),/Last verified reading/);
const original=new Date((ts-72*3600)*1000).toLocaleString('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
assert.ok(message().includes(original),'Use the original block time even if a different cache time is supplied');
await fire(2500,new Response('<!DOCTYPE html>',{headers:{'content-type':'application/json'}}));
assert.match(calls.at(-1).url,/view=holdings&t=\d+/);
assert.doesNotMatch(message(),/Unexpected token|DOCTYPE|JSON/i);assert.equal(writes,0);
await fire(10000,Response.json(reading(300,ts-1)));
assert.equal(element('avkatUsd').textContent,'$0.04');assert.equal(shown(),'3.00 avKAT');assert.equal(status(),'live');assert.equal(message(),'');
assert.equal(writes,1);assert.equal(timers.size,0);
const invalid=reading(301,ts);invalid.holdings.avkat.collateral_amount=null;
for(const response of [Response.json(reading(301,ts-500)),Response.json(reading(299,ts-1)),Response.json(reading(301,ts+400)),Response.json(invalid),
 Response.json(reading(301,ts,-1)),Response.json({error:'Unexpected token < !DOCTYPE'},{status:502})]){
 await refresh(response);
 assert.equal(status(),'stale');assert.equal(shown(),'3.00 avKAT');assert.equal(writes,1);
 assert.doesNotMatch(message(),/Unexpected token|DOCTYPE|JSON/i);
}
await fire(2500,html());await fire(10000,html());
assert.equal(timers.size,0,'Exhausted fast retries must return to the regular poll');
document.hidden=true;const count=calls.length;polls.get(60000)();assert.equal(calls.length,count);
document.hidden=false;
let complete;
answers.push(new Promise(resolve=>{complete=resolve;}));
events.visibilitychange();events.online();polls.get(60000)();
assert.equal(calls.length,count+1,'A visible page must have only one pending refresh');
complete(Response.json(reading(302,ts,5)));await settle();
assert.equal(shown(),'5.00 avKAT');assert.equal(status(),'live');assert.equal(writes,2);
assert.equal(JSON.parse(saved).v.head,302);
saved=null;nodes.get('personalAvkat').children=[new Element()];
answers.push(html());await import('../vkat.js?empty');await settle();
assert.equal(status(),'unavailable');assert.equal(shown(),'');
assert.doesNotMatch(message(),/Unexpected token|DOCTYPE|JSON/i);
await fire(2500,Response.json(reading(303,ts,1)));
assert.equal(status(),'live');assert.equal(shown(),'1.00 avKAT');
console.log('vKAT validates holdings, preserves dated readings through HTML and RPC failures, and recovers on retry or reconnect.');
