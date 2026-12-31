/* Katana pages, deep links, and the real Strategy refresh loop. */
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {setImmediate as settle} from 'node:timers/promises';
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const home=read('katana.html'),worker=read('sw.js');
assert(home.includes('href="/vkat.html"><span>avKAT</span>'));
const idsFor=page=>[...page.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
const ids=idsFor(read('strategy.html'));
const routes={lending:'katana.html',strategy:'strategy.html',vkat:'vkat.html'};
for(const [key,route] of Object.entries(routes)){
  const page=read(route),targets=idsFor(page);
  assert.equal(targets.length,new Set(targets).size,'Every control and status has its own target');
  for(const id of [key,key+'Stamp',key+'Health'])assert(targets.includes(id));
  for(const other of Object.keys(routes)){
    assert.equal(targets.includes(other),key===other);
    assert.equal(page.includes('src="/'+other+'.js?'),key===other,'Only the open page polls its reader');
  }
  assert.doesNotMatch(page,/katana-revenue.js|Katana income sources|revenueRows/);
  assert.equal(page.includes('src="/avkat-daily.js?'),key==='vkat');
  assert.equal(targets.includes('compoundRows'),key==='vkat');
  if(key!=='lending'){
    assert(home.includes('href="/'+route+'"'));
    assert(page.includes('class="katana-back" href="/katana.html"'));
    assert(!page.includes('http-equiv="refresh"'));
  }
  assert(worker.includes("'/"+route+"'"));
  for(const [,url] of page.matchAll(/(?:href|src)="(\/[^"]+\?v=\d+)"/g))assert(worker.includes("'"+url+"'"),url);
}
assert(read('lending.html').includes('content="0;url=/katana.html#lending"'));
for(const file of ['kat.html','kat.css','kat.js']){
  assert(!existsSync(new URL('../'+file,import.meta.url)));
  assert(!worker.includes("'/"+file+"'"));
  assert(!read('vkat.html').includes('/'+file));
}
for(const file of ['index','vercel/index','lp','lp-all','katana','strategy','vkat','uni','uni-trade','agent']){
  const menu=read(file+'.html').match(/<nav class="menu"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.equal((menu.match(/href="\/katana.html"/g)||[]).length,1,file);
  assert.doesNotMatch(menu,/href="\/(?:lending|strategy|vkat)\.html"/);
}
class Element{
  children=[];parts={};classList={toggle(){}};
  addEventListener(key,fn){this[key]=fn;}
  querySelectorAll(){return [];}
  querySelector(key){
    if(key==='.pool-empty')return this.children.find(c=>c.className.includes('pool-empty'));
    return this.parts[key]??=new Element();
  }
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(c=>c!==this);}
  append(child){child.remove();child.parent=this;this.children.push(child);}
}
const nodes=Object.fromEntries(ids.map(id=>[id,new Element()]));
const overview=nodes.strategyOverview.children=Array.from({length:4},()=>new Element());
const totals=()=>overview.map(cell=>cell.querySelector('.overview-value').textContent);
const rates=()=>nodes.pools.children.map(c=>c.querySelector('.apr').textContent);
const now=Math.floor(Date.now()/1000);
const sample=aprs=>({
  at:now,mode:'trading-fees',health:{complete:true},reward:{start:now,end:now+86400},pools:[],expected_pair_count:aprs.length,
  fee_pools:aprs.map((apr,i)=>({pool:'0x'+i,pairKey:String(i),kind:'fees',status:'fresh',price:2,fee_tier:.001,token0:{symbol:'KAT'},token1:{symbol:'USDC'},
    apr,tvl_usd:100*(i+1),fees:{volume_usd_24h:1000*(i+1),usd_24h:i+1},
    recent:Object.fromEntries([7,14,21,30].map(day=>[day,{complete:true}]))}))
});
let reply=sample([0,.05,0]),poll,cached,retry;
globalThis.window={addEventListener(){}};
globalThis.setTimeout=(fn,delay)=>{assert.equal(delay,4000);retry=fn;};
globalThis.document={getElementById:id=>nodes[id],createElement:()=>new Element(),addEventListener(){}};
globalThis.localStorage={getItem:()=>JSON.stringify({t:now,v:sample([.03,0,0])}),setItem:(_,value)=>{cached=JSON.parse(value);}};
globalThis.setInterval=(fn,delay)=>{if(delay===60000)poll=fn;};
globalThis.fetch=async url=>{assert.equal(url,'/api/strategy');return reply instanceof Response?reply:Response.json(reply);};
await import('../strategy.js');
await settle();
assert.deepEqual(rates(),['5.00%']);
assert.deepEqual(totals(),['$200','$2,000','$2.00','1']);
assert.equal(cached.v.fee_pools.length,3,'Display filters cannot discard source coverage');
assert.match(nodes.strategyStamp.innerHTML,/LIVE/);
reply=sample([null,0,.000001]);
reply.health.complete=false;
await poll();
assert.deepEqual(rates(),['<0.01%','—']);
assert.match(nodes.strategyStamp.innerHTML,/PARTIAL/);
reply=sample([0,0,0]);
await poll();
assert.match(nodes.pools.children[0].textContent,/zero fee APR/);
assert.equal(totals()[3],'0');
assert.match(nodes.strategyStamp.innerHTML,/LIVE/);
reply=sample([.04,0,.12]);
await poll();
assert.deepEqual(rates(),['12.00%','4.00%']);
nodes.poolSortDirection.change({target:{value:'asc'}});
assert.deepEqual(rates(),['4.00%','12.00%']);
assert.deepEqual(totals(),['$400','$4,000','$4.00','2']);
for(const type of ['text/html','application/json']){
  reply=new Response('<!DOCTYPE html>',{headers:{'content-type':type}});
  await poll();
  assert.match(nodes.strategyStamp.innerHTML,/STALE/);
  assert.doesNotMatch(nodes.strategyHealth.textContent,/DOCTYPE|Unexpected token|JSON/);
  assert.deepEqual(rates(),['4.00%','12.00%']);
  reply=sample([0,.01,.02]);
  await retry();
  assert.match(nodes.strategyStamp.innerHTML,/LIVE/);
  assert.deepEqual(rates(),['1.00%','2.00%']);
  reply=sample([.04,0,.12]);await poll();
}
console.log('KATANA navigation, isolated status, zero-fee filtering, totals, sorting and recovery passed.');
