import {WorkerEntrypoint} from 'cloudflare:workers';
import dashboard from './worker.mjs';
import {dataPaths} from '../../api/_investor-reads.mjs';
import {closedResponse} from './privacy.mjs';

// HTTP never reaches the original router. Cloudflare service bindings can
// still read the specific inputs needed by the private monitoring workflow.
export default class PausedWebsite extends WorkerEntrypoint {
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
