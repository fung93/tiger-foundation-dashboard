// Retire previously installed offline shells on their next update. Never
// serve a cached page from this worker, including during an API outage.
export const retire = `self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  const names=await caches.keys();
  await Promise.all(names.filter(key=>key.startsWith('tiger-')).map(key=>caches.delete(key)));
  await self.registration.unregister();
})()));`;

export function closedResponse(request) {
  const headers = new Headers({
    'cache-control':'private, no-store, max-age=0', 'x-robots-tag':'noindex, nofollow, noarchive',
    'x-content-type-options':'nosniff', 'x-tiger-paused':'254',
  });
  if (new URL(request.url).pathname === '/sw.js' && ['GET','HEAD'].includes(request.method)) {
    headers.set('content-type','text/javascript; charset=utf-8');
    headers.set('service-worker-allowed','/');
    return new Response(request.method === 'GET' ? retire : null, {headers});
  }
  headers.set('clear-site-data','"cache", "storage", "cookies"');
  headers.set('content-security-policy',"default-src 'none'; frame-ancestors 'none'");
  return new Response(null, {status:404, headers});
}
