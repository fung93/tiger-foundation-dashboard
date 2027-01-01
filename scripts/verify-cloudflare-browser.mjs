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
 for(const path of ['/lp.html','/','/uni-trade.html','/uni.html','/katana.html','/strategy.html','/vkat.html']){
  const context=await browser.newContext({viewport:{width:1366,height:900},acceptDownloads:false}),page=await context.newPage(),failures=new Map();let runtimeErrors=0;
  await context.route('**/api/agent**',route=>route.fulfill({status:401,contentType:'application/json',body:'{"authenticated":false}'}));
  page.on('pageerror',()=>{runtimeErrors++;});
  page.on('requestfailed',request=>{
   const url=new URL(request.url());if(url.pathname.startsWith('/api/agent'))return;
   const source=url.origin===WEBSITE?url.pathname:url.hostname;
   failures.set(source,failureCategory(request.failure()?.errorText||''));
  });
  try{
   const detail=path==='/strategy.html'||path==='/vkat.html';
   let response=await page.goto(WEBSITE+(detail?'/katana.html':path),{waitUntil:'domcontentloaded',timeout:30000});
   if(detail){
    [response]=await Promise.all([
     page.waitForResponse(r=>r.request().isNavigationRequest()&&r.ok()),
     page.locator('.katana-bar a[href="'+path+'"]').click()
    ]);
   }
   await page.waitForFunction(path=>{
    if(path==='/')return window.LIVE_ON===true;
    if(path==='/lp.html')return document.getElementById('stamp')?.dataset.state==='live'&&!document.getElementById('health')?.textContent.trim();
    if(path==='/uni.html')return document.querySelector('#stamp .st')?.textContent==='LIVE'
      &&document.getElementById('pools')?.dataset.history==='loaded'
      &&['base','bnb'].every(key=>document.querySelector('.uni-pool[id^="uni-'+key+'-"]'));
    if(path==='/katana.html')return document.querySelector('#lendingStamp .st')?.textContent==='LIVE'
      &&!document.querySelector('#lendingHealth.on');
    if(path==='/strategy.html')return document.querySelector('#strategyStamp .st')?.textContent==='LIVE'
      &&document.querySelector('#strategy .recent button:enabled,#strategy .pool-empty')!==null;
    if(path==='/vkat.html')return document.querySelector('#vkatStamp')?.dataset.state==='live'
      &&!document.querySelector('a[href="/kat.html"]')&&document.querySelectorAll('#compoundRows tr').length===7
      &&document.getElementById('compoundHistory')?.dataset.state==='ready'
      &&document.querySelectorAll('#compoundRows .ratio-amount').length===7
      &&document.querySelector('#compoundTotalRatio .ratio-amount')!==null
      &&document.querySelector('#compoundTotalUsd')?.textContent.includes('$');
    return document.querySelector('#stamp .st')?.textContent==='LIVE'
      &&['uniCapital','uniWorth','uniPnl'].every(id=>/^[-+]?\$[\d,]/.test(document.getElementById(id)?.textContent||''));
   },path,{timeout:path==='/vkat.html'?95000:65000}).catch(()=>{});
   const state=await page.evaluate(path=>{
    if(path==='/'){
     const warnings=window.LAST_DATA?.live_health?.warnings||[];
     return {live:window.LIVE_ON===true,rendered:!!window.LAST_DATA,warningChains:[...new Set(warnings.map(text=>['katana','robinhood','base','arc','solana'].find(chain=>String(text).toLowerCase().includes(chain))||'other'))]};
    }
    if(path==='/lp.html')return {live:document.getElementById('stamp')?.dataset.state==='live',rendered:!!document.getElementById('c6')?.children.length,
     healthWarning:!!document.getElementById('health')?.textContent.trim(),positionCount:document.querySelectorAll('#c6 .lpw').length};
    if(path==='/uni.html'){
     // Exercise only the local calculator. Report coverage, never the entered values.
     const rangesVerified=[...document.querySelectorAll('.uni-pool')].some(card=>{
       card.querySelector('.pool-head').click();
       card.querySelector('input[value="stable"]').click();
       const lower=card.querySelector('[data-input="lowerPrice"]'),upper=card.querySelector('[data-input="upperPrice"]');
       const spot=upper.valueAsNumber;
       return [[.7,.9],[.9,1.1],[1.1,1.3]].every(([lo,hi])=>{
         for(const [field,factor] of [[lower,lo],[upper,hi]]){
           field.valueAsNumber=spot*factor;
           field.dispatchEvent(new Event('input',{bubbles:true}));
         }
         const values=card.querySelectorAll('.uni-result-value');
         return values.length===4&&values[2].textContent.includes('$')&&values[3].textContent.includes('%')
           &&!!card.querySelector('.uni-current-earnings')===(lo>1||hi<1)
           &&!!card.querySelector('.uni-swap-note')===(hi>1);
       });
     });
     const forecastsVerified=['base','bnb'].every(key=>{
       const cards=[...document.querySelectorAll('.uni-pool[id^="uni-'+key+'-"]')];
       return cards.some(card=>{
         if(!card.classList.contains('open'))card.querySelector('.pool-head').click();
         card.querySelector('input[value="balanced"]').click();
         // A short history can legitimately have no path-based forecast yet.
         // Check selection and the conditional fee estimate at every duration.
         for(const hours of [1,3,6,12,168,24]){
           const button=card.querySelector('[data-hours="'+hours+'"]');
           if(!button)return false;
           button.click();
           if(button.getAttribute('aria-pressed')!=='true'||card.querySelectorAll('[data-hours][aria-pressed="true"]').length!==1||
              !card.querySelectorAll('.uni-result-value')[2]?.textContent.includes('$'))return false;
         }
         const scenarios=[...card.querySelectorAll('.uni-scenario')];
         return scenarios.length===3&&scenarios.every(row=>row.textContent.includes('%')&&row.textContent.includes('$'));
       });
     })&&!document.querySelector('.uni-pool .pl-compare,.uni-pool [name="position"],.uni-pool [name="gas"],.uni-pool [name="swap"]');
     const poolFreshness=Object.fromEntries(['base','bnb'].map(key=>{
       const cards=[...document.querySelectorAll('.uni-pool[id^=\"uni-'+key+'-\"]:not([hidden])')];
       return [key,{quotes:cards.length>0&&cards.every(c=>c.dataset.liveQuote==='true'),
         history:cards.length>0&&cards.every(c=>c.dataset.currentHistory==='true')}];
     }));
     const poolTotals=Object.fromEntries(['base','bnb'].map(key=>{
       const cards=[...document.querySelectorAll('.uni-pool[id^="uni-'+key+'-"]')];
       return [key,cards.length>0&&cards.every(card=>['volume','fees','apr'].every(field=>
         card.querySelector('[data-read="'+field+'"]')?.textContent.includes(field==='apr'?'%':'$')))];
     }));
     return {live:document.querySelector('#stamp .st')?.textContent==='LIVE',rendered:rangesVerified&&forecastsVerified&&poolTotals.base&&poolTotals.bnb,
       rangesVerified,forecastsVerified,poolTotals,poolFreshness,healthWarning:!!document.getElementById('health')?.textContent.trim()};
    }
    if(path==='/katana.html')return {live:document.querySelector('#lendingStamp .st')?.textContent==='LIVE',
      rendered:document.querySelectorAll('#lendingOverview .overview-value').length===5
        &&document.querySelector('.katana-bar nav a[href="/vkat.html"] span')?.textContent.trim()==='avKAT'
        &&document.querySelectorAll('.katana-bar nav a').length===2&&!document.querySelector('#strategy,#vkat'),
      healthWarning:!!document.querySelector('#lendingHealth.on')};
    if(path==='/strategy.html'){
     const rates=[...document.querySelectorAll('#pools .pool-card .apr')];
     const zeroRates=rates.filter(el=>/^0(?:\.0+)?%$/.test(el.textContent.trim())).length;
     const enabled=document.querySelectorAll('#strategy .recent button:enabled').length;
     return {live:document.querySelector('#strategyStamp .st')?.textContent==='LIVE',
       rendered:!document.querySelector('#lending,#vkat')&&zeroRates===0&&(rates.length?enabled>0:!!document.querySelector('#pools .pool-empty')),
       poolCount:rates.length,zeroRates,enabledRanges:enabled,healthWarning:!!document.querySelector('#strategyHealth.on')};
    }
    if(path==='/vkat.html'){
     const cards=[...document.querySelectorAll('#network .overview-value,#personalAvkat .overview-value')];
     const compoundDays=document.querySelectorAll('#compoundRows tr').length;
     const priced=el=>/^\$[\d,]+\.\d{2}$/.test(el?.textContent.trim()||'');
     const pricedDays=[...document.querySelectorAll('#compoundRows td:nth-child(3)')].filter(priced).length;
     const hasChange=cell=>/^[+-]?\d+\.\d{6}$/.test(cell?.querySelector('.ratio-amount')?.textContent)
       &&/^[+-]?\d+\.\d{3}%$/.test(cell.querySelector('small')?.textContent);
     const ratioDays=[...document.querySelectorAll('#compoundRows td:nth-child(4)')].filter(hasChange).length;
     const hasValues=hasChange(document.getElementById('compoundTotalRatio'))&&priced(document.getElementById('avkatUsd'))&&priced(document.getElementById('compoundTotalUsd'));
     const compoundStatus=document.getElementById('compoundHistory')?.dataset.state;
     return {live:document.getElementById('vkatStamp')?.dataset.state==='live',compoundDays,compoundStatus,pricedDays,ratioDays,hasValues,
       rendered:!document.querySelector('#lending,#strategy,a[href="/kat.html"]')&&cards.length===4&&cards.every(card=>/^[0-9]/.test(card.textContent.trim()))
         &&compoundDays===7&&pricedDays===7&&ratioDays===7&&hasValues&&compoundStatus==='ready'&&!document.querySelector('#revenueRows'),healthWarning:!!document.querySelector('#vkatHealth.on')};
    }
    const money=id=>/^[-+]?\$[\d,]/.test(document.getElementById(id)?.textContent||'');
    const logo=document.querySelector('.uni-watermark'),cards=[...document.querySelectorAll('main .card,main .lpw')];
    const logoBehindCards=!!logo&&Number(getComputedStyle(logo).zIndex)<Number(getComputedStyle(document.querySelector('main')).zIndex)
      &&cards.length>0&&cards.every(card=>getComputedStyle(card).backgroundColor.startsWith('rgb('));
    return {live:document.querySelector('#stamp .st')?.textContent==='LIVE',rendered:!!document.getElementById('uniLps')&&logoBehindCards,logoBehindCards,
      hasCapital:money('uniCapital'),hasValue:money('uniWorth'),hasPnl:money('uniPnl'),
      strategyWarning:!!document.getElementById('strategyHealth')?.textContent.trim(),
      lpWarning:!!document.getElementById('lpHealth')?.textContent.trim(),
      historyVisible:!!document.querySelector('#tradeNetwork,#tradeHealth,#tradeHistory,.uni-trade-table')};
   },path);
   state.headerBell=await page.locator('.tf-header-actions .tf-language-bar + #tigerAgentBell').isVisible();
   state.clockAtTopRight=await page.evaluate(()=>{
    const header=document.querySelector('.tf-status-header'),clock=header?.querySelector('.stamp,.ts');
    if(!clock||getComputedStyle(header).position!=='sticky')return false;
    window.scrollTo(0,400);
    const box=clock.getBoundingClientRect(),row=header.querySelector('.hdr-inner').getBoundingClientRect();
    return header.getBoundingClientRect().top===0&&box.top>=0&&box.bottom<=row.bottom+1&&Math.abs(box.right-row.right)<1;
   });
   if(path==='/'||path==='/lp.html'){
    const calendar=page.locator((path==='/'?'#earnCard ':'')+'[data-earnings-calendar] button');
    state.earningsCalendar=await calendar.isVisible();
    if(state.earningsCalendar){
     const period=await page.locator('#earnLabel').allTextContents();
     await calendar.click({timeout:5000});
     state.earningsCalendar=await page.locator('.pl-dialog[open] .pl-calendar button[aria-pressed="true"]')
       .waitFor({timeout:16000}).then(()=>true,()=>false);
     const options=await page.locator('.pl-dialog [name=series] option').evaluateAll(opts=>opts.map(o=>o.value));
     state.earningsCalendar&&=options.join(',')==='change,wallet,defi,paid'&&!await page.locator('.pl-dialog input').count();
     const signedChanges=await page.locator('#pl-day .pl-line').evaluateAll(rows=>rows.length===4&&
       rows.every(row=>/^([+-]\$[\d,.]+|\$0\.00|—)$/.test(row.lastElementChild?.textContent.trim()||'')));
     state.earningsCalendar&&=signedChanges;
     await page.keyboard.press('Escape');
     state.earningsCalendar&&=period.join('')===(await page.locator('#earnLabel').allTextContents()).join('');
    }
    state.rendered&&=state.earningsCalendar;
   }
   if(path==='/vkat.html'){
    const removed=await context.request.get(WEBSITE+'/kat.html',{maxRedirects:0,timeout:15000});
    state.katTradesRemoved=[404,410].includes(removed.status());
    state.rendered&&=state.katTradesRemoved;
   }
   if(detail){
    await page.locator('.katana-back').click();
    await page.locator('#lendingTitle').waitFor({timeout:15000});
    state.backToKatana=true;
   }
   checks.push({path,status:response.status(),ok:response.ok()&&state.live&&state.rendered&&state.headerBell&&state.clockAtTopRight&&runtimeErrors===0
    &&(path==='/'||(path!=='/uni-trade.html'?!state.healthWarning:state.hasCapital&&state.hasValue&&state.hasPnl&&!state.historyVisible&&!state.strategyWarning&&!state.lpWarning)),...state,runtimeErrors,
    ...(failures.size?{failedSources:Object.fromEntries(failures)}:{})});
  }catch(error){checks.push({path,status:0,ok:false,reason:failureCategory(String(error)),runtimeErrors});}
  finally{await context.close();}
 }
}finally{await browser.close();}
const result={ok:checks.every(c=>c.ok),checks},text=JSON.stringify(result);console.log(text);
if(process.env.GITHUB_ACTIONS==='true')console.log('::'+(result.ok?'notice':'error')+' title=Cloudflare browser::'+text.replace(/%/g,'%25'));
if(!result.ok)process.exitCode=1;
