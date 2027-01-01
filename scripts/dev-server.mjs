/* Local dashboard and optional, separately configured local investment agent. */
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {readFile, realpath, stat} from 'node:fs/promises';
import {dirname, extname, isAbsolute, relative, resolve, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {localInvestor} from './local-investor.mjs';
import {uniStrategyReview,reviewBanner,REVIEW_SCENARIOS} from './fixtures/uni-strategy-review.mjs';

const DEFAULT_ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const API_NAMES=new Set(['lpbook','vault','fables','morpho','lp','strategy','uni','kat-trades','vkat','agent','agent-telegram','agent-monitor']);
const AGENT_POSTS=new Set(['/api/agent','/api/agent-telegram','/api/agent-monitor','/api/agent-investor']);
const MIME={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json; charset=utf-8',
  '.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.jpg':'image/jpeg','.jpeg':'image/jpeg',
  '.gif':'image/gif','.webp':'image/webp','.woff':'font/woff','.woff2':'font/woff2',
  '.txt':'text/plain; charset=utf-8','.md':'text/markdown; charset=utf-8'};

const DEVELOPMENT_WORKER=`// Development only: use the network, never a cached production shell.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  await Promise.all((await caches.keys()).filter(key=>key.startsWith('tiger-')).map(key=>caches.delete(key)));
  await self.registration.unregister();
})()));
`;

function inside(root,target){
  const path=relative(root,target);
  return path!== '..'&&!path.startsWith('..'+sep)&&!isAbsolute(path);
}
function hidden(path){return path.split(/[\\/]/).some(part=>part.startsWith('.'));}
function send(response,status,body,type='text/plain; charset=utf-8'){
  response.statusCode=status;
  response.setHeader('content-type',type);
  response.setHeader('cache-control','no-store');
  response.end(body);
}

/** Start a preview and return the listening server. Use port:0 for an unused test port. */
export async function createPreviewServer({root=DEFAULT_ROOT,host='127.0.0.1',port=4200,investor={}}={}){
  if(host!=='127.0.0.1')throw new Error('This dashboard only listens on 127.0.0.1.');
  if(!Number.isInteger(port)||port<0||port>65535)throw new Error('PORT must be an integer from 0 to 65535');
  const base=await realpath(root);
  const agent=await localInvestor({...investor,root:base});
  const server=createServer(async(request,response)=>{
    response.setHeader('x-content-type-options','nosniff');
    response.setHeader('x-frame-options','SAMEORIGIN');
    response.setHeader('referrer-policy','same-origin');
    response.setHeader('cross-origin-resource-policy','same-origin');
    const headers=request.headers, localPort=server.address().port;
    const authority=headers.host, suffix=localPort===80?'':':'+localPort;
    // A loopback listener alone doesn't stop DNS rebinding or forwarded hosts.
    if(request.socket.remoteAddress!=='127.0.0.1' ||
       !['127.0.0.1'+suffix,'localhost'+suffix].includes(authority) ||
       (headers.origin!==undefined && headers.origin!=='http://'+authority) ||
       (headers['sec-fetch-site'] && !['none','same-origin'].includes(headers['sec-fetch-site'])) ||
       Object.keys(headers).some(k=>k==='forwarded'||k.startsWith('x-forwarded-')||k==='cf-connecting-ip')){
      send(response,403,'Local access only.');return;
    }
    let pathname,review=null;
    try{
      try{const ref=new URL(request.headers.referer),expected=new URL('http://'+request.headers.host);
        if(['http:','https:'].includes(ref.protocol)&&ref.host===expected.host&&ref.pathname==='/__review/uni-strategy')review=ref.searchParams.get('scenario')||'reuse';
      }catch{/* Ordinary requests use real readers. */}
      const raw=(request.url||'/').split(/[?#]/,1)[0];
      if(!raw.startsWith('/')||raw.startsWith('//'))throw new Error('Invalid request path');
      pathname=decodeURIComponent(raw);
      if(pathname.includes('\0')||pathname.includes('\\'))throw new Error('Invalid request path');
    }catch{
      send(response,400,'Invalid request path.');return;
    }
    if(request.method!=='GET'&&request.method!=='HEAD'&&!(request.method==='POST'&&AGENT_POSTS.has(pathname))){
      response.setHeader('allow','GET, HEAD');
      send(response,405,'Only GET and HEAD are supported for this route.');return;
    }
    if(hidden(pathname)){send(response,403,'This path is not available in preview.');return;}
    try{
      if(pathname==='/api/agent-investor'){
        if(agent){await agent.handle(request,response);return;}
        const post=request.method==='POST';
        const status=post?{error:'Configure the local investment agent first.'}:
          {configured:false,authenticated:false,readiness:{origin:false,owner:false,storage:false,monitor:false,analyst:false}};
        send(response,post?503:200,request.method==='HEAD'?undefined:JSON.stringify(status),MIME['.json']);return;
      }
      // Explicit examples live only in this development server. Ordinary page/API
      // requests never fall back to fixture balances when a real source fails.
      if(pathname==='/__review/uni-strategy'){
        const scenario=new URL(request.url,'http://local.invalid').searchParams.get('scenario')||'reuse';
        if(!Object.hasOwn(REVIEW_SCENARIOS,scenario)){send(response,400,'Unknown review scenario.');return;}
        const target=await realpath(resolve(base,'uni-trade.html'));
        if(!inside(base,target)||hidden(relative(base,target))){send(response,403,'Review page is outside the preview files.');return;}
        const html=(await readFile(target,'utf8')).replace('<main class="book-content">','<main class="book-content">'+reviewBanner(scenario));
        send(response,200,request.method==='HEAD'?undefined:html,MIME['.html']);return;
      }
      if(pathname==='/uni-strategy.json'&&review&&Object.hasOwn(REVIEW_SCENARIOS,review)){
        const {strategy}=uniStrategyReview(review);
        send(response,200,request.method==='HEAD'?undefined:JSON.stringify({...strategy.book,complete:true,errors:{}}),MIME['.json']);return;
      }
      if(pathname==='/uni-trades.json'&&review&&Object.hasOwn(REVIEW_SCENARIOS,review)){
        const {trade}=uniStrategyReview(review),book={...trade.book,trades:trade.trades,flows:trade.flows,quotes:trade.quotes,walletReadings:trade.wallets,historyComplete:true};
        send(response,200,request.method==='HEAD'?undefined:JSON.stringify(book),MIME['.json']);return;
      }
      if(['/api/data','/api/data/','/api/history','/api/history/'].includes(pathname))pathname=pathname.replace('/api','').replace(/\/$/,'')+'.json';
      if(pathname==='/dashboard')pathname='/dashboard.html';
      if(pathname==='/local')pathname='/local.html';
      if(pathname.startsWith('/api/')){
        const name=pathname.slice('/api/'.length);
        if(!API_NAMES.has(name)){send(response,404,'API not found.');return;}
        if(review&&Object.hasOwn(REVIEW_SCENARIOS,review)){
          const fixture=uniStrategyReview(review),view=new URL(request.url,'http://local.invalid').searchParams.get('view'),value=name==='lpbook'?fixture.lp:name==='uni'&&view==='history'?fixture.history:name==='uni'&&view==='trades'?fixture.trade:name==='uni'&&view==='market'?fixture.market:name==='uni'&&view==='strategy'?fixture.strategy:null;
          if(value){send(response,200,request.method==='HEAD'?undefined:JSON.stringify(value),MIME['.json']);return;}
        }
        const target=await realpath(resolve(base,'api',name+'.mjs'));
        if(!inside(base,target)||hidden(relative(base,target))){send(response,403,'API is outside the workspace.');return;}
        const handler=(await import(pathToFileURL(target).href)).default;
        if(typeof handler!=='function')throw new Error('API handler is not a function');
        const internalHost='127.0.0.1:'+server.address().port;
        // Handlers fetch their own JSON files through loopback, not a private cloud URL.
        request.headers.host=internalHost;
        request.headers['x-forwarded-host']=internalHost;
        request.headers['x-forwarded-proto']='http';
        request.query=Object.fromEntries(new URL(request.url,'http://'+internalHost).searchParams);
        response.status=function(code){this.statusCode=code;return this;};
        response.json=function(value){this.setHeader('content-type','application/json; charset=utf-8');this.end(JSON.stringify(value));return this;};
        response.setHeader('cache-control','no-store');
        await handler(request,response);
        if(!response.writableEnded)response.end();
        return;
      }
      if(pathname==='/sw.js'){
        response.setHeader('service-worker-allowed','/');
        send(response,200,DEVELOPMENT_WORKER,MIME['.js']);return;
      }
      const target=await realpath(resolve(base,pathname==='/'?'index.html':pathname.slice(1)));
      const rel=relative(base,target);
      if(!inside(base,target)||hidden(rel)||rel.split(sep)[0].toLowerCase()==='api'){
        send(response,403,'This path is outside the preview files.');return;
      }
      const info=await stat(target);
      if(!info.isFile()){send(response,404,'File not found.');return;}
      response.statusCode=200;
      response.setHeader('content-type',MIME[extname(target).toLowerCase()]||'application/octet-stream');
      response.setHeader('content-length',info.size);
      response.setHeader('cache-control','no-store');
      response.end(request.method==='HEAD'?undefined:await readFile(target));
    }catch(error){
      if(response.writableEnded)return;
      if(response.headersSent){response.destroy(error);return;}
      if(error.code==='ENOENT'||error.code==='ENOTDIR')send(response,404,'File not found.');
      else send(response,502,JSON.stringify({error:String(error.message||error)}),'application/json; charset=utf-8');
    }
  });
  try {
    await new Promise((success,failure)=>{server.once('error',failure);server.listen(port,host,()=>{server.removeListener('error',failure);success();});});
  } catch(error){agent?.close();throw error;}
  if(agent){
    server.once('close',()=>agent.close());
    agent.start(server.address().port);
  }
  return server;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const host=process.env.HOST||'127.0.0.1',port=Number(process.env.PORT||4200);
  const server=await createPreviewServer({host,port,investor:{
    accessKey:process.env.TIGER_LOCAL_ACCESS_KEY, openaiKey:process.env.TIGER_LOCAL_OPENAI_KEY,
  }});
  const url='http://127.0.0.1:'+server.address().port;
  console.log('Tiger Foundation is available only on this computer at '+url);
  if(process.platform==='win32' && process.argv.includes('--open')){
    spawn('explorer.exe',[url],{windowsHide:true,stdio:'ignore'}).on('error',()=>console.log('Open '+url));
  }
}
