import assert from 'node:assert/strict';
import {verifySite} from './verify-privacy.mjs';

const legacy='https://tiger-foundation-dashboard.vercel.app';
const web='https://tigerfoundation.evalissol.workers.dev';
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
  assert.deepEqual(result,{site,root:status,checked:30});
  assert(seen.has('GET /lpbook.json') && seen.has('POST /api/agent-investor') && seen.has('GET /sw.js'));
}

for(const [site,response] of [
  [legacy,()=>new Response('<html>dashboard</html>')],
  [legacy,()=>payment('Payment Required',{})],
  [legacy,()=>payment('PAYMENT_REQUIRED\nTiger Foundation private sample')],
  [legacy,()=>payment('{"wallet":"private sample"}',{'content-type':'application/json',server:'Vercel'})],
  [legacy,()=>payment('Unknown 402')],
  [web,()=>payment()],
  [web,()=>Response.redirect('https://example.org/')],
]){
  let count=0;
  await assert.rejects(verifySite(site,{retries:0,fetcher:async url=>{
    count++;
    return url===site+'/'?response():new Response(null,{status:404});
  }}),error=>/29\/30 passed/.test(error.message)&&!error.message.includes('private sample'));
  assert.equal(count,30,'All routes must be checked even if the homepage fails.');
}
console.log('Verified blocked Vercel responses, data rejection and independent checks of every route.');
