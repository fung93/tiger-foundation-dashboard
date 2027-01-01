import { WorkflowEntrypoint } from 'cloudflare:workers';
import { scheduledReview, scheduledDialogueCheck } from '../api/_investor.mjs';

export class InvestmentReview extends WorkflowEntrypoint {
  async run(event, step) {
    // While the website is paused keep private monitoring, but don't buy
    // background analyses the owner can't see. The bounded recovery below
    // is the only approved paid work and retains its original attempt IDs.
    const status=await step.do('Review the investment schedule', { retries: { limit: 0, delay: '1 second' } },
      async () => scheduledReview({...this.env, INVESTOR_OPENAI_KEY:undefined}, event.payload));
    try {
      const dialogue=await scheduledDialogueCheck(this.env,event.payload,step);
      if(dialogue)return {status,dialogue};
    } catch { /* Independent of monitoring. */ }
    return status;
  }
}
