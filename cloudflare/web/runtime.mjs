import {WorkerEntrypoint} from 'cloudflare:workers';
import dashboard from './worker.mjs';
import {dataPaths} from '../../api/_investor-reads.mjs';

// Public requests use the normal dashboard router. Background monitoring
// has a separate, read-only service binding restricted to known inputs.
export default class DashboardWebsite extends WorkerEntrypoint {
  fetch(request) {
    return dashboard.fetch(request, this.env, this.ctx);
  }
  scheduled(event) {
    return dashboard.scheduled(event, this.env, this.ctx);
  }
  readDashboard(request) {
    if (request.method !== 'GET' || !dataPaths.has(new URL(request.url).pathname)) {
      return new Response(null, {status:404});
    }
    return dashboard.fetch(new Request(request.url, {redirect:'manual'}), this.env, this.ctx);
  }
}
