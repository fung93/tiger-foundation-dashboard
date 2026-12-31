import { WorkflowEntrypoint } from 'cloudflare:workers';
import { scheduledReview, scheduledDialogueCheck } from '../api/_investor.mjs';

export class InvestmentReview extends WorkflowEntrypoint {
  async run(event, step) {
    // Do not replay ambiguous paid calls. Only a status goes to Workflow logs.
    const status=await step.do('Review the investment schedule', { retries: { limit: 0, delay: '1 second' } },
      async () => scheduledReview(this.env, event.payload));
    try { await scheduledDialogueCheck(this.env,event.payload,step); } catch { /* Independent of monitoring. */ }
    return status;
  }
}
