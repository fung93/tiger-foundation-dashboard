/* Bounded JSON / SSE transport shared by the two server-only Katana clients.
   No credentials, wallet parameters, redirects or client-selected URLs. */
export const KATANA_MCP_URL = 'https://mcp.katana.network/mcp';
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BYTES = 131072;
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = category => { throw Object.assign(new Error('Katana MCP reading unavailable.'), { category }); };
async function boundedBody(response, signal, requestId) {
  if (Number(response.headers.get('content-length')) > MAX_BYTES) fail('response_too_large');
  if (response.body === null) return '';
  if (!response.body?.getReader) fail('invalid_response');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let bytes = 0, text = '',chunks=0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break;
      if(++chunks>256)fail('response_too_large');
      bytes += next.value.byteLength;
      if (bytes > MAX_BYTES) fail('response_too_large');
      text += decoder.decode(next.value, { stream: true });
      // A streamable-HTTP POST can finish its JSON-RPC result while the SSE
      // connection remains open. Stop after a complete result, not after EOF.
      if(requestId!==undefined&&/^text\/event-stream\b/i.test(response.headers.get('content-type')||'')){
        const normalized=text.replaceAll('\r\n','\n'),end=normalized.lastIndexOf('\n\n');
        if(end>=0){const complete=normalized.slice(0,end+2),events=complete.split(/\n\n+/).filter(part=>/^data:/m.test(part));
          if(events.length>20)fail('invalid_response');
          for(const event of events){
            let row;try{row=JSON.parse(event.split('\n').filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n'));}catch{fail('invalid_response');}
            if(object(row)&&Object.hasOwn(row,'id')){rpcResult(complete,'text/event-stream',requestId);return complete;}
          }
        }
      }
    }
    return text + decoder.decode();
  } finally { signal.removeEventListener('abort', cancel); void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function rpcResult(text, contentType, id) {
  let messages;
  try {
    if (/^text\/event-stream\b/i.test(contentType)) {
      messages = text.replaceAll('\r\n', '\n').split(/\n\n+/).filter(part => /^data:/m.test(part)).map(part => {
        const data = part.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        return JSON.parse(data);
      });
    } else if (/^application\/json\b/i.test(contentType)) messages = [JSON.parse(text)];
    else fail('unsupported_transport');
  } catch (error) { if (error.category) throw error; fail('invalid_response'); }
  if (!messages.length || messages.length > 20 || messages.some(row => !object(row) || row.jsonrpc !== '2.0'
    || row.method && Object.hasOwn(row, 'id'))) fail('invalid_response');
  const replies = messages.filter(row => Object.hasOwn(row, 'id'));
  if (replies.length !== 1 || replies[0].id !== id || replies[0].error || !object(replies[0].result)) fail('rpc_error');
  return replies[0].result;
}

export async function katanaSession({controller,fetcher,limit,onRequest}) {
    let session, version, id = 0;
    const request = async (method, params, notification = false) => {
      if (controller.signal.aborted) fail('timeout');
      const requestId = notification ? undefined : ++id;
      if (onRequest() > limit) fail('request_budget');
      const response = await fetcher(KATANA_MCP_URL, { method: 'POST', redirect: 'manual', cache: 'no-store', signal: controller.signal,
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
          ...(session ? { 'mcp-session-id': session } : {}), ...(version ? { 'mcp-protocol-version': version } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', ...(notification ? {} : { id: requestId }), method, ...(params ? { params } : {}) }) });
      if (controller.signal.aborted) fail('timeout');
      if (response.redirected || response.url && response.url !== KATANA_MCP_URL) fail('redirect_rejected');
      if (!response.ok) fail(response.status === 429 ? 'rate_limited' : response.status >= 300 && response.status < 400 ? 'redirect_rejected' : 'http_' + response.status);
      if (method === 'initialize') {
        const value = response.headers.get('mcp-session-id');
        if (value && (value.length > 200 || /[^\x21-\x7e]/.test(value))) fail('invalid_session');
        session = value || null;
      }
      const text = await boundedBody(response, controller.signal,requestId);
      if (notification) { if (text.trim() && response.status !== 202 && response.status !== 204) fail('invalid_notification_response'); return; }
      return rpcResult(text, response.headers.get('content-type') || '', requestId);
    };
    const init = await request('initialize', { protocolVersion: VERSIONS[0], capabilities: {},
      clientInfo: { name: 'tiger-foundation-readonly', version: '1.0.0' } });
    if (!VERSIONS.includes(init.protocolVersion) || !object(init.capabilities?.tools)) fail('unsupported_protocol');
    version = init.protocolVersion;
    await request('notifications/initialized', null, true);
    const catalog = await request('tools/list');
    if (!Array.isArray(catalog.tools) || catalog.tools.length > 128) fail('invalid_catalog');
    return {init,catalog,request};
}
