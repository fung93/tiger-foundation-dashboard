/* Owner-requested remote MCP, server side only. The model never receives an
   arbitrary remote tool, URL, credentials or authority to execute transactions. */
import { createHash } from 'node:crypto';
import { inspectKatanaMCPResult } from './_agent-katana-mcp-format.mjs';

import {KATANA_MCP_URL,katanaSession} from './_katana-mcp-client.mjs';
export {KATANA_MCP_URL};
export const KATANA_MCP_SCHEMA = 'katana-mcp-v3';
// This exact read tool was already used and documented in AGENTS.md (1 Nov).
// A discovered tool's description/readOnlyHint does not authorize new tools.
export const KATANA_MCP_READ_TOOLS = Object.freeze(['get_kat_gauges']);
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = category => { throw Object.assign(new Error('Katana MCP reading unavailable.'), { category }); };
const hash = value => createHash('sha256').update(value).digest('hex');
const clean = (value, max = 100) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : null;
export const katanaMCPEnabled = env => env?.AGENT_KATANA_MCP_ENABLED === 'true';

export async function readKatanaMCP({ env = {}, fetcher = fetch, now = Date.now, timeoutMs = 4500 } = {}) {
  const clock = () => typeof now === 'function' ? now() : now;
  const base = { schemaVersion: KATANA_MCP_SCHEMA, endpoint: KATANA_MCP_URL,
    checkedAt: new Date(clock()).toISOString(), status: 'disabled', calls: 0,
    availableToolCount: 0, readOnlyTools: [], gauges: [], evidence: null, responseFormat:null,errorCategory: null,
    authority: 'Supplemental indexed reference; existing chain and Merkl observations take priority.' };
  if (!katanaMCPEnabled(env)) return base;
  const controller = new AbortController(); let timer;
  const run = async () => {
    const {init,catalog,request}=await katanaSession({controller,fetcher,limit:4,onRequest:()=>++base.calls});
    base.status = 'connected'; base.availableToolCount = catalog.tools.length;
    base.server = { name: clean(init.serverInfo?.name), version: clean(init.serverInfo?.version) };
    const tool = catalog.tools.find(row => KATANA_MCP_READ_TOOLS.includes(row?.name));
    if (!tool || catalog.tools.filter(row => row?.name === tool.name).length !== 1
      || tool.annotations?.destructiveHint === true || !object(tool.inputSchema) || tool.inputSchema.type !== 'object'
      || tool.inputSchema.required != null && (!Array.isArray(tool.inputSchema.required) || tool.inputSchema.required.length)) return base;
    base.readOnlyTools = [tool.name];
    const result = await request('tools/call', { name: tool.name, arguments: {} });
    if (result.isError === true) fail('tool_error');
    const raw = JSON.stringify(result);
    base.status = 'ready'; base.checkedAt = new Date(clock()).toISOString();
    const parsed=inspectKatanaMCPResult(result);
    base.gauges=parsed.gauges;base.responseFormat=parsed.format;
    if(parsed.format.reason==='tool_reported_error')return {...base,status:'unavailable',errorCategory:'tool_data_error'};
    base.evidence = { id: 'mcp:' + hash(raw), tool: tool.name, retrievedAt: base.checkedAt,
      sourceObservedAtVerified: false, source: KATANA_MCP_URL,
      contentHash: hash(raw), untrustedReference: true, parsedGaugeCount: base.gauges.length };
    return base;
  };
  try {
    return await Promise.race([run(), new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(Object.assign(new Error(), { category: 'timeout' })); }, Math.min(8000, Math.max(100, timeoutMs)));
    })]);
  } catch (error) {
    // Raw error text/URLs, session IDs, descriptions and server instructions are
    // never retained or sent to the model. Do not fail the first-party readers.
    return { ...base, status: 'unavailable', gauges: [], evidence: null,
      errorCategory: error.category || (controller.signal.aborted ? 'timeout' : 'transport') };
  } finally { clearTimeout(timer); controller.abort(); }
}

export function katanaMCPDiagnostic(reading, env = {}) {
  return { enabled: katanaMCPEnabled(env), endpoint: KATANA_MCP_URL,
    status: reading?.status || (katanaMCPEnabled(env) ? 'unverified' : 'disabled'),
    checkedAt: reading?.checkedAt || null, availableToolCount: reading?.availableToolCount || 0,
    readOnlyTools: (reading?.readOnlyTools || []).filter(name => KATANA_MCP_READ_TOOLS.includes(name)),
    parsedGaugeCount:reading?.evidence?.parsedGaugeCount??reading?.parsedGaugeCount??0,
    responseFormat:reading?.responseFormat||null,
    evidenceId: reading?.evidence?.id || reading?.evidenceId || null, errorCategory: reading?.errorCategory || null };
}
