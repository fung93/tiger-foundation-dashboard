import {WorkerEntrypoint} from 'cloudflare:workers';
import dashboard from './worker.mjs';
import {closedResponse} from './privacy.mjs';
import {dataPaths} from '../../api/_investor-reads.mjs';

// HTTP stays closed even if someone reconnects a domain in Cloudflare.
// Only the private service binding can call readDashboard.
export default class DashboardWebsite extends WorkerEntrypoint {
  fetch(request) {
    return closedResponse(request);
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
