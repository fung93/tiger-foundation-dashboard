// No response bodies, access credentials or financial information in CI logs.
import {setTimeout as sleep} from 'node:timers/promises';

const website = 'https://tiger-foundation-web.evalissol.workers.dev';
const paths = ['/','/index.html','/dashboard.html','/agent.html','/katana.html','/vkat.html',
  '/uni-trade.html','/uni.html','/lp.html','/lp-all.html','/strategy.html','/lending.html','/widget.html','/dashboard.js','/agent.js',
  '/data.json','/lpbook.json','/claims.json','/history.json','/uni-trades.json','/uni-pools.json',
  '/api/lpbook','/api/uni','/api/strategy','/api/vkat','/api/vault','/api/morpho',
  '/api/agent-investor?action=status','/api/agent-investor','/sw.js'];
async function check(site, path) {
  const sw = path==='/sw.js';
  const method = path==='/api/agent-investor' ? 'POST' : 'GET';
  let response;
  try {
    response=await fetch(site+path,{method,redirect:'manual',signal:AbortSignal.timeout(9000),
      headers:{'cache-control':'no-cache'}});
    const paused=response.headers.get('x-tiger-paused')==='254';
    if(!paused) {
      if([401,403,404,410,451,530].includes(response.status))return response.status;
      throw Error('Unexpected HTTP '+response.status);
    }
    if(!response.headers.get('cache-control')?.includes('no-store'))throw Error('Waiting for deployment');
    if(sw && response.status===200) {
      const script=await response.text();
      if(script.includes('registration.unregister()') && !script.includes('fetch('))return 'retired';
    } else if(response.status===404 && (await response.arrayBuffer()).byteLength===0) return 404;
    throw Error('Expected an empty rejection');
  } catch(error) {
    if(error.cause?.code==='ENOTFOUND')return 'DNS absent';
    throw Error(site+path+' '+(response?.status||'request failed'));
  } finally { await response?.body?.cancel().catch(()=>{}); }
}

async function closed(site) {
  for(let attempt=0;;attempt++) {
    try {
      const root=await check(site,'/');
      const tests=paths.slice(1);
      for(let i=0;i<tests.length;i+=5) await Promise.all(tests.slice(i,i+5).map(path=>check(site,path)));
      console.log(site,root,tests.length+1,'checks passed');
      return;
    } catch(error) {
      if(attempt>=18)throw error;
      await sleep(12000);
    }
  }
}
const sites=[website, 'https://tigerfoundation.evalissol.workers.dev',
  'https://tiger-foundation-dashboard.evalissol.workers.dev',
  'https://tiger-foundation-dashboard.vercel.app'];
const results=await Promise.allSettled(sites.map(closed));
for(const result of results)if(result.status==='rejected'){
  console.error('Could not confirm closure:',result.reason.message);
  process.exitCode=1;
}
