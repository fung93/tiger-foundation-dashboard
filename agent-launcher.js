/* A private agent drawer shared by the full dashboard pages. */
(function(){
  'use strict';
  if(document.getElementById('tigerAgentLaunch')||location.pathname==='/agent.html')return;
  if(!document.querySelector('link[href^="/agent.css"]')){var css=document.createElement('link');css.rel='stylesheet';css.href='/agent.css?v=246';document.head.append(css);}
  var button=document.createElement('button');button.id='tigerAgentLaunch';button.type='button';button.className='agent-launch-button';button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls','tigerAgentDrawer');
  var icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('fill','none');icon.setAttribute('stroke','currentColor');icon.setAttribute('stroke-width','1.6');icon.setAttribute('aria-hidden','true');var path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','M12 3l2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4z');icon.append(path);button.append(icon,document.createTextNode('Agent'));
  var bell=document.createElement('button');bell.type='button';bell.id='tigerAgentBell';bell.className='agent-bell';
  bell.setAttribute('aria-haspopup','dialog');bell.setAttribute('aria-controls','tigerAgentDrawer');
  var mark=icon.cloneNode(true);mark.firstChild.setAttribute('d','M18 10a6 6 0 0 0-12 0c0 5-2 5-2 7h16c0-2-2-2-2-7M10 20a2.3 2.3 0 0 0 4 0M12 2v2');
  var count=document.createElement('span');count.hidden=true;count.className='agent-count';count.setAttribute('aria-live','polite');
  bell.append(mark,count);
  var inbox=false,ticket=0,unread=0;
  function badge(n){
    var zh=document.documentElement.lang==='zh-CN';
    count.hidden=!n;count.textContent=n?String(n):'';unread=n;
    bell.setAttribute('aria-label',(zh?'通知中心':'Notifications')+(n?' · '+n+(zh?' 条未读':' unread'):''));
    button.lastChild.nodeValue=zh?'助手':'Agent';
    full.textContent=zh?'打开完整页面 ↗':'Open full page ↗';
    close.setAttribute('aria-label',zh?'关闭助手':'Close agent');
  }
  async function refresh(){
    if(document.hidden)return;
    var current=++ticket;
    try{
      var response=await fetch('/api/agent-investor',{method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'content-type':'application/json'},body:JSON.stringify({action:'badge'}),signal:AbortSignal.timeout(10000)});
      var value=await response.json();
      if(current===ticket)badge(response.ok&&value.authenticated&&Number.isInteger(value.unread)?value.unread:0);
    }catch{if(current===ticket)badge(0);}
  }
  var dialog=document.createElement('dialog');dialog.id='tigerAgentDrawer';dialog.className='agent-drawer';dialog.setAttribute('aria-label','Tiger Foundation agent');
  var head=document.createElement('div');head.className='agent-drawer-head';var full=document.createElement('a');full.href='/agent.html';full.textContent='Open full page ↗';var close=document.createElement('button');close.type='button';close.className='agent-drawer-close';close.setAttribute('aria-label','Close agent');close.textContent='×';head.append(full,close);
  var frame=document.createElement('iframe');frame.title='Private portfolio agent';frame.referrerPolicy='same-origin';dialog.append(head,frame);document.body.append(button,dialog);
  bell.setAttribute('data-i18n-skip','');
  function attachBell(){
    var bar=document.querySelector('.tf-header-actions .tf-language-bar');
    if(bar)bar.after(bell);
    else document.querySelector('header .theme-actions,.hdr .hdr-side')?.prepend(bell);
  }
  if(document.querySelector('.tf-language-bar'))attachBell();
  else document.addEventListener('DOMContentLoaded',attachBell,{once:true});
  badge(0);refresh();
  setInterval(refresh,60000);
  document.addEventListener('visibilitychange',refresh);
  window.addEventListener('tf-language-change',function(){badge(unread);});
  window.addEventListener('pagehide',function(){++ticket;badge(0);});
  if(typeof BroadcastChannel==='function'){
    var channel=new BroadcastChannel('tiger-investor');
    channel.onmessage=function(event){
      if(event.data==='logout'){++ticket;badge(0);}
      if(Number.isInteger(event.data?.unread)){++ticket;badge(event.data.unread);}
    };
  }
  var previousFocus=null,wasLocked=false;
  function focusAgent(){if(frame.contentWindow)frame.contentWindow.postMessage({type:'tiger-agent-focus',inbox:inbox},location.origin);}
  function opened(){return dialog.open;}
  function finishClose(){refresh();button.setAttribute('aria-expanded','false');if(!wasLocked)document.documentElement.classList.remove('agent-drawer-open');if(previousFocus&&previousFocus.isConnected)previousFocus.focus();}
  function closeAgent(){if(opened())dialog.close();}
  button.addEventListener('click',function(){openPanel(false);});
  bell.addEventListener('click',function(){openPanel(true);});
  function openPanel(notifications){
    inbox=notifications;
    previousFocus=document.activeElement;wasLocked=document.documentElement.classList.contains('agent-drawer-open');
    var first=!frame.hasAttribute('src');
    if(first)frame.src='/agent.html?panel=1';
    dialog.showModal();document.documentElement.classList.add('agent-drawer-open');button.setAttribute('aria-expanded','true');close.focus();
    if(!first)focusAgent();
  }
  close.addEventListener('click',closeAgent);dialog.addEventListener('close',finishClose);
  dialog.addEventListener('click',function(event){if(event.target===dialog){var rect=dialog.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)closeAgent();}});
  frame.addEventListener('load',function(){if(opened())focusAgent();});
  window.addEventListener('message',function(event){if(event.origin===location.origin&&event.source===frame.contentWindow&&event.data&&event.data.type==='tiger-agent-close')closeAgent();});
})();
