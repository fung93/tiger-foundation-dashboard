// No response bodies, access credentials or financial information in CI logs.
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {snapshots} from './build-cloudflare.mjs';
import {retire} from '../cloudflare/web/privacy.mjs';

const privateAgent = 'https://tiger-foundation-dashboard.evalissol.workers.dev';
const legacy = 'https://tiger-foundation-dashboard.vercel.app';
export const closedSites = [
  'https://tiger-foundation-web.evalissol.workers.dev',
  'https://tigerfoundation.evalissol.workers.dev',
  privateAgent, legacy,
];
const paths = ['/','/index.html','/dashboard.html','/agent.html','/katana.html','/vkat.html',
  '/uni-trade.html','/uni.html','/lp.html','/lp-all.html','/strategy.html','/lending.html','/widget.html','/dashboard.js','/agent.js',
  ...snapshots.map(name=>'/'+name),
  '/api/lpbook','/api/uni','/api/strategy','/api/vkat','/api/vault','/api/morpho','/api/lp','/api/fables','/api/kat-trades',
  '/api/agent-investor?action=status','/api/agent-investor','/sw.js'];
// Vercel returns a payment error while the old account is blocked.
// Only accept its own denial page on that exact host. A 402 alone is
// insufficient to show that no dashboard page or snapshot was returned.
async function blockedByVercel(response) {
  const viaVercel=response.headers.has('x-vercel-id') || /^vercel$/i.test(response.headers.get('server'));
  if(!viaVercel || /json|javascript|image/i.test(response.headers.get('content-type'))) return false;
  const text=await response.text();
  if(text.length>65536 || /^\s*[[{]|tiger[ -]foundation|0x[0-9a-f]{40}|\b(?:wallet|lpbook|positions|balances)\b|agent-investor|dashboard\.js/i.test(text))return false;
  const error=response.headers.get('x-vercel-error') || '';
  return /(?:DEPLOYMENT|ACCOUNT)[_ ](?:DISABLED|BLOCKED|PAUSED)|PAYMENT[_ ]REQUIRED|(?:account|deployment) (?:is|has been) (?:disabled|blocked|paused)/i.test(error+' '+text);
}

async function check(site, path, fetcher) {
  const sw = path==='/sw.js';
  const method = path==='/api/agent-investor' ? 'POST' : 'GET';
  let response;
  try {
    response=await fetcher(site+path,{method,redirect:'manual',signal:AbortSignal.timeout(9000),
      headers:{'cache-control':'no-cache'}});
    const paused=response.headers.get('x-tiger-paused')==='254';
    if(!paused) {
      if(site===legacy && response.status===402 && await blockedByVercel(response))return 402;
      if([401,403,404,410,451].includes(response.status)) {
        // A denial status alone cannot prove that no dashboard data leaked.
        const text=await response.text();
        if(text.length<=65536 && !/^\s*[[{]|0x[0-9a-f]{40}|Tiger Foundation|dashboard\.js|tiger-v\d+-|agent-investor\.js/i.test(text))return response.status;
      }
      throw Error('Unexpected HTTP '+response.status);
    }
    if(!response.headers.get('cache-control')?.includes('no-store'))throw Error('Waiting for deployment');
    if(sw && response.status===200) {
      const script=await response.text();
      if(script===retire)return 'retired';
    } else if(response.status===404 && (await response.arrayBuffer()).byteLength===0) return 404;
    throw Error('Expected an empty rejection');
  } catch(error) {
    if(error.cause?.code==='ENOTFOUND')return 'DNS absent';
    throw Error(site+path+' '+(response?.status||'request failed'));
  } finally { await response?.body?.cancel().catch(()=>{}); }
}

export async function verifySite(site,{fetcher=fetch, retries=18}={}) {
  const results=new Map();
  let pending=paths;
  // Keep going after a denied or inconclusive homepage. Recheck only
  // unresolved URLs so a single failed probe cannot hide any other result.
  for(let attempt=0;;attempt++) {
    const failures=[];
    for(let i=0;i<pending.length;i+=5) {
      await Promise.all(pending.slice(i,i+5).map(async path=>{
        try {results.set(path,await check(site,path,fetcher));}
        catch(error){failures.push({path,reason:error.message});}
      }));
    }
    if(!failures.length)return {site,root:results.get('/'),checked:results.size};
    if(attempt>=retries)throw Error(results.size+'/'+paths.length+' passed. '+failures.map(f=>f.reason).join(', '));
    pending=failures.map(f=>f.path);
    await sleep(12000);
  }
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  await Promise.all(closedSites.map(async site=>{
    try {
      const {root,checked}=await verifySite(site);
      console.log(site,root,checked,'checks passed');
    } catch(error) {
      console.error('Could not confirm closure:',error.message);
      process.exitCode=1;
    }
  }));
}
