import assert from 'node:assert/strict';
import {closedSites,verifySite} from './verify-privacy.mjs';
import {closedResponse} from '../cloudflare/web/privacy.mjs';

const legacy='https://tiger-foundation-dashboard.vercel.app';
const web='https://tiger-foundation-web.evalissol.workers.dev';
assert.deepEqual(new Set(closedSites),new Set([web,'https://tigerfoundation.evalissol.workers.dev',
  'https://tiger-foundation-dashboard.evalissol.workers.dev',legacy]));
const denied=await verifySite(web,{retries:0,fetcher:async(url,init)=>closedResponse(new Request(url,init))});
assert.equal(denied.checked,44);
assert.equal(denied.root,404);
const payment=(text='Payment Required\nDEPLOYMENT_DISABLED', headers={server:'Vercel'})=>
  new Response(text,{status:402,headers});
for(const [site,response,status] of [[legacy,()=>payment(),402],
  [legacy,()=>payment('This deployment has been disabled',{'x-vercel-id':'example'}),402],
  [web,()=>new Response(null,{status:404}),404]]){
  const seen=new Set();
  const result=await verifySite(site,{retries:0,fetcher:async(url,init)=>{
    assert.equal(init.redirect,'manual');
    seen.add(init.method+' '+new URL(url).pathname);
    return response();
  }});
  assert.deepEqual(result,{site,root:status,checked:44});
  assert(seen.has('GET /lpbook.json') && seen.has('POST /api/agent-investor') && seen.has('GET /sw.js'));
}

for(const [site,response] of [
  [legacy,()=>new Response('<html>dashboard</html>')],
  [legacy,()=>payment('Payment Required',{})],
  [legacy,()=>payment('PAYMENT_REQUIRED\nTiger Foundation private sample')],
  [legacy,()=>payment('{"wallet":"private sample"}',{'content-type':'application/json',server:'Vercel'})],
  [legacy,()=>payment('Unknown 402')],
  [web,()=>payment()],
  [web,()=>new Response('{"wallet":"private sample"}',{status:404})],
  [web,()=>new Response('temporary outage',{status:503})],
  [web,()=>Response.redirect('https://example.org/')],
]){
  let count=0;
  await assert.rejects(verifySite(site,{retries:0,fetcher:async url=>{
    count++;
    return url===site+'/'?response():new Response(null,{status:404});
  }}),error=>/43\/44 passed/.test(error.message)&&!error.message.includes('private sample'));
  assert.equal(count,44,'All routes must be checked even if the homepage fails.');
}
for(const leaked of ['/uni-trade.html','/lpbook.json','/api/uni','/sw.js']) {
  await assert.rejects(verifySite(web,{retries:0,fetcher:async url=>
    url===web+leaked ? new Response('private sample') : new Response(null,{status:404})
  }),error=>error.message.includes(web+leaked) && !error.message.includes('private sample'));
}
console.log('Verified blocked Vercel responses, data rejection and independent checks of every route.');
