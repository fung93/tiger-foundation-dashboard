import { WorkflowEntrypoint } from 'cloudflare:workers';
import { scheduledReview } from '../api/_investor.mjs';

export class InvestmentReview extends WorkflowEntrypoint {
  async run(event, step) {
    // Do not replay ambiguous paid calls. Only a status goes to Workflow logs.
    return step.do('Review the investment schedule', { retries: { limit: 0, delay: '1 second' } },
      async () => scheduledReview(this.env, event.payload));
  }
}
