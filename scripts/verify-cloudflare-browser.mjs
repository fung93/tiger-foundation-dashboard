/* Real public-page check from a clean browser. Only status/coverage metadata is
   recorded: no balances, messages, cookies, screenshots or response bodies. */
import {existsSync} from 'node:fs';
import {WEBSITE,failureCategory} from './verify-cloudflare.mjs';

const {chromium}=await import(process.env.TIGER_BROWSER_MODULE||'/tmp/tiger-cloudflare-browser/node_modules/playwright/index.mjs');
const executablePath=['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'].find(existsSync);
if(!executablePath)throw Error('The verification browser is unavailable');
const browser=await chromium.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
const checks=[];
try{
 for(const path of ['/lp.html','/','/uni-trade.html','/strategy.html','/vkat.html']){
  const context=await browser.newContext({viewport:{width:1366,height:900},acceptDownloads:false}),page=await context.newPage(),failures=new Map();let runtimeErrors=0;
  await context.route('**/api/agent**',route=>route.fulfill({status:401,contentType:'application/json',body:'{"authenticated":false}'}));
  page.on('pageerror',()=>{runtimeErrors++;});
  page.on('requestfailed',request=>{
   const url=new URL(request.url());if(url.pathname.startsWith('/api/agent'))return;
   const source=url.origin===WEBSITE?url.pathname:url.hostname;
   failures.set(source,failureCategory(request.failure()?.errorText||''));
  });
  try{
   const response=await page.goto(WEBSITE+path,{waitUntil:'domcontentloaded',timeout:30000});
   await page.waitForFunction(path=>{
    if(path==='/')return window.LIVE_ON===true;
    if(path==='/lp.html')return document.getElementById('stamp')?.dataset.state==='live'&&!document.getElementById('health')?.textContent.trim();
    if(path==='/vkat.html')return document.getElementById('stamp')?.dataset.state==='live'
      &&!document.getElementById('health')?.textContent.trim();
    if(path==='/strategy.html')return document.querySelector('#stamp .st')?.textContent==='LIVE'
      &&document.querySelector('.pool-card .recent button:enabled')!==null;
    return document.querySelector('#stamp .st')?.textContent==='LIVE'
      &&['uniCapital','uniWorth','uniPnl'].every(id=>/^[-+]?\$[\d,]/.test(document.getElementById(id)?.textContent||''));
   },path,{timeout:65000}).catch(()=>{});
   const state=await page.evaluate(path=>{
    if(path==='/'){
     const warnings=window.LAST_DATA?.live_health?.warnings||[];
     return {live:window.LIVE_ON===true,rendered:!!window.LAST_DATA,warningChains:[...new Set(warnings.map(text=>['katana','robinhood','base','arc','solana'].find(chain=>String(text).toLowerCase().includes(chain))||'other'))]};
    }
    if(path==='/lp.html')return {live:document.getElementById('stamp')?.dataset.state==='live',rendered:!!document.getElementById('c6')?.children.length,
     healthWarning:!!document.getElementById('health')?.textContent.trim(),positionCount:document.querySelectorAll('#c6 .lpw').length};
    if(path==='/vkat.html'){
     const cards=[...document.querySelectorAll('#network .overview-value,#personalAvkat .overview-value')];
     return {live:document.getElementById('stamp')?.dataset.state==='live',
       rendered:cards.length===4&&cards.every(card=>/^[0-9]/.test(card.textContent.trim())),
       healthWarning:!!document.getElementById('health')?.textContent.trim()};
    }
    if(path==='/strategy.html'){
     const count=document.querySelectorAll('.pool-card').length,enabled=document.querySelectorAll('.recent button:enabled').length;
     return {live:document.querySelector('#stamp .st')?.textContent==='LIVE',rendered:count>0&&enabled>0,
       poolCount:count,enabledRanges:enabled,healthWarning:!!document.getElementById('health')?.textContent.trim()};
    }
    const money=id=>/^[-+]?\$[\d,]/.test(document.getElementById(id)?.textContent||'');
    return {live:document.querySelector('#stamp .st')?.textContent==='LIVE',rendered:!!document.getElementById('uniLps'),
      hasCapital:money('uniCapital'),hasValue:money('uniWorth'),hasPnl:money('uniPnl'),
      strategyWarning:!!document.getElementById('strategyHealth')?.textContent.trim(),
      lpWarning:!!document.getElementById('lpHealth')?.textContent.trim(),
      historyVisible:!!document.querySelector('#tradeNetwork,#tradeHealth,#tradeHistory,.uni-trade-table')};
   },path);
   checks.push({path,status:response.status(),ok:response.ok()&&state.live&&state.rendered&&runtimeErrors===0
    &&(path==='/'||(path!=='/uni-trade.html'?!state.healthWarning:state.hasCapital&&state.hasValue&&state.hasPnl&&!state.historyVisible&&!state.strategyWarning&&!state.lpWarning)),...state,runtimeErrors,
    ...(failures.size?{failedSources:Object.fromEntries(failures)}:{})});
  }catch(error){checks.push({path,status:0,ok:false,reason:failureCategory(String(error)),runtimeErrors});}
  finally{await context.close();}
 }
}finally{await browser.close();}
const result={ok:checks.every(c=>c.ok),checks},text=JSON.stringify(result);console.log(text);
if(process.env.GITHUB_ACTIONS==='true')console.log('::'+(result.ok?'notice':'error')+' title=Cloudflare browser::'+text.replace(/%/g,'%25'));
if(!result.ok)process.exitCode=1;
