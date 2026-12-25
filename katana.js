/* Resolve links from the former combined page before loading its readers.
   Use a fixed list so a fragment can never supply a navigation URL. */
(function(){
  const home=/^\/katana(?:\.html)?\/?$/.test(location.pathname);
  if(home){
    function openBookmark(){
      if(location.hash==='#strategy')location.replace('/strategy.html');
      if(location.hash==='#vkat')location.replace('/vkat.html');
    }
    openBookmark();
    window.addEventListener('hashchange',openBookmark);
    return;
  }
  if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});

  // Direct visits and new tabs use the link's KATANA destination. In the
  // same tab, Back restores the previous dashboard page and scroll position.
  if(!document.referrer||history.length<2)return;
  const previous=new URL(document.referrer);
  if(previous.origin!==location.origin||previous.pathname===location.pathname)return;
  document.addEventListener('click',event=>{
    if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    if(!event.target.closest('.katana-back'))return;
    event.preventDefault();
    history.back();
  });
})();
