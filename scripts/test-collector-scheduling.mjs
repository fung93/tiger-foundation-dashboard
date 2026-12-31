import {VAULT_WALLET,FORMER_VAULT} from '../vault-config.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

function workflow(name) {
  return readFileSync(new URL('../.github/workflows/update-'+name+'.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
}

function jobSteps(yaml) {
  return yaml.split('\n    steps:\n')[1].split(/^      - /m).slice(1);
}

for (const name of ['data', 'uni-trades', 'uni-strategy', 'uni-pools']) {
  const yaml = workflow(name);
  assert.ok(yaml.includes('concurrency:\n  group: update-'+name+'\n  cancel-in-progress: false'), name+' keeps its own queue');
  const [firstStep] = jobSteps(yaml);
  assert.match(firstStep, /^uses: actions\/checkout@/);
  assert.match(firstStep, /^          ref: refs\/heads\/main$/m, name+' must read current main after waiting in the queue');
  if (name === 'data' || name === 'uni-strategy') {
    assert.match(yaml, /  workflow_run:\n    workflows: .+\n    branches: \[main\]\n    types: \[completed\]/);
    assert.ok(yaml.includes("if: github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.full_name == github.repository"));
  }
}

const strategy = workflow('uni-strategy');
assert.ok(strategy.includes('workflows: [Update UNI trade history, Update UNI pool readings]'));
assert.ok(strategy.includes("UNI_POOL_WAKE: ${{ github.event_name == 'workflow_run' && github.event.workflow_run.name == 'Update UNI pool readings' }}"));

const dashboard=workflow('data');
assert.ok(dashboard.includes("id: uni\n        if: github.event_name == 'schedule'\n        run: node scripts/uni-health.mjs due"));
for(const kind of ['trades','pools']){
  const collector=workflow('uni-'+kind);
  assert.match(collector,/^  workflow_call:$/m);
  assert.ok(collector.includes("github.event_name == 'schedule'"));
  assert.ok(dashboard.includes(kind+": ${{ steps.uni.outputs."+kind+" }}"));
  assert.ok(dashboard.includes("!cancelled() && github.event_name == 'schedule' && needs.update.outputs."+kind+
    " == 'true' }}\n    uses: ./.github/workflows/update-uni-"+kind+".yml"),
    'Only scheduled dashboard jobs may reuse the '+kind+' writer');
}
assert.ok(dashboard.includes('uni-wallet:\n    needs: [update, uni-pools]'));

// Exercise only the real due step against temporary checkpoints. Never start a writer.
const steps = jobSteps(workflow('data'));
const due = steps.find(step => step.includes('\n        id: due\n'));
const gate = due.split('\n        run: |\n')[1].replace(/^          /gm, '');
const directory = mkdtempSync(join(tmpdir(), 'collector-scheduling-'));
const now = Date.parse('2026-12-05T07:30:00Z');
function fixture({event = 'schedule', dataAge = 0, lpAge = 0, behind = 0, errors = {}, lpOnly = false, vault = VAULT_WALLET} = {}) {
  const run = {ts: now/1000 - lpAge, behind: {katana: 0, robinhood: 0, base: behind}, errors};
  writeFileSync(join(directory, 'lpbook.json'), JSON.stringify({runs: [run]}));
  writeFileSync(join(directory, 'data.json'), JSON.stringify({vault:{address:vault},last_updated: new Date(now - dataAge*1000).toISOString()}));
  writeFileSync(join(directory, 'outputs'), '');
  execFileSync('bash', ['-e', '-c', gate], {cwd: directory, env: {
    PATH: process.env.PATH, NODE_OPTIONS: '--require=./clock.cjs', GITHUB_OUTPUT: 'outputs',
    EVENT_NAME: event, LP_ONLY: String(lpOnly),
  }});
  return Object.fromEntries(readFileSync(join(directory, 'outputs'), 'utf8').trim().split(/\r?\n/).map(line => line.split('=')));
}

try {
  mkdirSync(join(directory, 'scripts'));
  writeFileSync(join(directory,'vault-config.mjs'),readFileSync(new URL('../vault-config.mjs',import.meta.url)));
  const health = new URL('./lpbook-health.mjs', import.meta.url).href;
  writeFileSync(join(directory, 'scripts/lpbook-health.mjs'), 'export {lpBookHealth} from '+JSON.stringify(health));
  writeFileSync(join(directory, 'clock.cjs'), 'Date.now = () => '+now);
  const skip = {lp: 'false', go: 'false'}, lp = {lp: 'true', go: 'false'};
  assert.deepEqual(fixture({event: 'workflow_run'}), skip, 'A queued wake-up skips newly saved checkpoints');
  assert.deepEqual(fixture({dataAge: 19799, lpAge: 2700}), skip, 'Both snapshots remain fresh through their cutoffs');
  assert.deepEqual(fixture({lpAge: 2701}), lp, 'LP history is due just after 45 minutes');
  assert.deepEqual(fixture({event: 'workflow_run', behind: 1}), lp, 'A new but unfinished scan retries immediately');
  assert.deepEqual(fixture({errors: {base: 'timeout'}}), lp, 'A source failure retries immediately');
  assert.deepEqual(fixture({dataAge: 19800}), {lp: 'false', go: 'true'}, 'Full refresh is due at 5.5 hours');
  assert.deepEqual(fixture({event:'push',vault:FORMER_VAULT}),{lp:'true',go:'true'},'A replacement Vault refreshes both checkpoints immediately');
  assert.deepEqual(fixture({event: 'push', dataAge: 20000}), lp, 'Collector releases immediately refresh just LP history');
  assert.deepEqual(fixture({event: 'workflow_dispatch'}), {lp: 'true', go: 'true'}, 'Manual full refresh bypasses age checks');
  assert.deepEqual(fixture({event: 'workflow_dispatch', lpOnly: true, dataAge: 19801}), lp, 'Manual LP-only stays scoped even if full data is due');
} finally {
  rmSync(directory, {recursive: true, force: true});
}
console.log('Four collector queues and ten dashboard scheduling fixtures passed.');
