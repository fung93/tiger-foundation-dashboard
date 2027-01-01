import { WorkflowEntrypoint } from 'cloudflare:workers';
import { scheduledReview, scheduledDialogueCheck } from '../api/_investor.mjs';

export class InvestmentReview extends WorkflowEntrypoint {
  async run(event, step) {
    // Scheduled reviews and signed-in chat share the existing monthly meter.
    // The one-time recovery uses the original attempt IDs and cannot repeat.
    const status=await step.do('Review the investment schedule', { retries: { limit: 0, delay: '1 second' } },
      async () => scheduledReview(this.env, event.payload));
    try {
      const dialogue=await scheduledDialogueCheck(this.env,event.payload,step);
      if(dialogue)return {status,dialogue};
    } catch { /* Independent of monitoring. */ }
    return status;
  }
}
