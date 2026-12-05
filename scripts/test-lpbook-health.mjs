import assert from 'node:assert/strict';
import {lpBookHealth} from './lpbook-health.mjs';
let checks=0;const eq=(a,b,note)=>{assert.deepEqual(a,b,note);checks++;};
const now=Date.parse('2026-12-05T07:30:00Z'),run={ts:now/1000,behind:{katana:0,robinhood:0,base:0}},book={runs:[run]};
eq(lpBookHealth(book,{now}).ok,true,'A current run with verified coverage for every chain passes');
for(const bad of [null,{runs:[]},{runs:[{...run,ts:run.ts-5401}]},{runs:[{...run,ts:run.ts+120}]},
 {runs:[{...run,behind:{base:0}}]},{runs:[{...run,behind:{...run.behind,base:-1}}]},{runs:[{...run,errors:[]}]}])
 eq(lpBookHealth(bad,{now}).ok,false,'Missing, old, future or incomplete health cannot mark the writer successful');
const behind=lpBookHealth({runs:[{...run,behind:{...run.behind,base:95120}}]},{now});
eq(behind.ok,false,'A successful process exit cannot conceal an unfinished history scan');
eq(behind.remainingBlocks,{base:95120},'The health gate retains the exact backlog for operational diagnosis');
const failed=lpBookHealth({runs:[{...run,errors:{base:'HTTP 403 private-fixture-secret',robinhood:'Live reading budget reached'}}],balance:123456.78},{now});
eq(failed.ok,false,'An upstream failure makes the saved-history gate fail');
eq(failed.sourceFailures,{base:'provider_access',robinhood:'reading_budget'},'Logs contain failure categories rather than raw provider messages');
eq(JSON.stringify(failed).includes('private-fixture-secret')||JSON.stringify(failed).includes('123456.78'),false,'Health logs cannot disclose provider details or financial values');
eq(lpBookHealth({runs:[{...run,ts:run.ts-5401},run]},{now}).ok,true,'A recovered complete run clears an earlier failure');
eq(book.runs[0],run,'A health check never edits the financial ledger');
console.log('LP collector freshness, per-chain coverage, failure reporting and recovery: '+checks+' assertions passed.');
