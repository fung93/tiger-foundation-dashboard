// All tests are offline. No account, production key, model, RPC or external requests.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import vm from 'node:vm';
import {closedResponse,retire} from '../cloudflare/web/privacy.mjs';
import {createPreviewServer} from './dev-server.mjs';
const origin='https://tiger-foundation-web.evalissol.workers.dev';
for(const file of readdirSync(new URL('../',import.meta.url)).filter(f=>/\.(json|html|js|css|mjs|webmanifest)$/.test(f)&&f!=='sw.js')
  .concat(['','api/agent-investor?action=status','api/uni','api/agent','api/vkat','api/strategy','../','%64ata.json'])){
  for(const method of ['GET','OPTIONS','POST','HEAD']){
    const request=new Request(origin+'/'+file,{method,headers:{host:'localhost:4200',origin:'http://localhost:4200',
      'x-forwarded-host':'127.0.0.1','cf-connecting-ip':'127.0.0.1',cookie:'session=fake',authorization:'Bearer fake'}});
    const result=await closedResponse(request);
    assert.equal(result.status,404,file);
    assert.equal(await result.text(),'');
    assert.match(result.headers.get('cache-control'),/no-store/);
    assert.match(result.headers.get('clear-site-data'),/storage/);
  }
}
const sw=await closedResponse(new Request(origin+'/sw.js?old'));
assert.equal(await sw.text(),retire);
const events={},removed=[];
let retired=false;
vm.runInNewContext(retire,{self:{registration:{unregister:()=>{retired=true;}},skipWaiting(){},addEventListener:(n,cb)=>{events[n]=cb;}},
  caches:{keys:async()=>['tiger-v253-data','other','tiger-v253-shell'],delete:async k=>removed.push(k)}});
await events.activate({waitUntil:p=>p});
assert(retired && !events.fetch);
assert.deepEqual(removed,['tiger-v253-data','tiger-v253-shell']);

for(const f of ['vercel.json','vercel/vercel.json']){
  const cfg=JSON.parse(readFileSync(new URL('../'+f,import.meta.url)));
  assert.equal(cfg.routes[0].status,404);
  assert.equal(cfg.routes[0].src,'/(.*)');
}
console.log('Public denial, old offline caches and legacy sites passed.');
if(process.getBuiltinModule?.('node:sqlite')){
  const directory=mkdtempSync(join(tmpdir(),'tiger-local-'));
  const accessKey='test-local-credential-for-login-only';
  let server;
  try {
    server=await createPreviewServer({port:0,investor:{directory,accessKey}});
    const url='http://127.0.0.1:'+server.address().port;
    let cookie='';
    const api=async(action,payload={})=>{
      const result=await fetch(url+'/api/agent-investor',{method:'POST',
        headers:{'content-type':'application/json',origin:url,cookie},body:JSON.stringify({action,...payload})});
      if(result.headers.has('set-cookie'))cookie=result.headers.get('set-cookie').split(';')[0];
      return {status:result.status,body:await result.json()};
    };
    assert.equal((await api('status')).body.authenticated,false);
    assert.equal((await api('login',{accessKey:'bad'})).status,401);
    assert.equal((await api('login',{accessKey})).body.authenticated,true);
    assert.match(cookie,/^tiger_investor=/);
    const status=await api('status');
    assert.equal(status.body.authenticated,true);
    assert.equal(status.body.watch.controls.enabled,false);
    assert.deepEqual((await api('conversation')).body.conversation.turns,[]);
    assert.equal((await api('logout')).body.authenticated,false);
    assert.equal((await api('status')).body.authenticated,false);
    assert.equal((await fetch(url+'/investment.sqlite')).status,404);
    console.log('Local SQLite agent login, session, history isolation and logout passed.');
  } finally {
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    rmSync(directory,{recursive:true,force:true});
  }
}
