/* Server-only request state. A Free Worker has 50 total subrequests, including
   asset/cache operations. Keep RPC retries below that ceiling and never share
   active network operations between different Worker invocations. */
import {AsyncLocalStorage} from 'node:async_hooks';

const storage=new AsyncLocalStorage(),health=new Map();
const bindings={base:'BASE_RPC_URL',bnb:'BNB_RPC_URL',robinhood:'ROBINHOOD_RPC_URL'};
export const PUBLIC_READ_LIMIT=46;

export function withPublicReadContext(env,read,{limit=PUBLIC_READ_LIMIT}={}){
 if(!Number.isSafeInteger(limit)||limit<1||limit>PUBLIC_READ_LIMIT)throw Error('Invalid public reading budget');
 return storage.run({env,limit,used:0,owner:Symbol('public reading'),resources:new Map()},read);
}
export function publicReadStats(){const c=storage.getStore(),root=c?.root||c;return c?{used:root.used,limit:root.limit}:null;}
// An opaque identity only; caches must never retain a request or its I/O context.
export function publicReadOwner(){const c=storage.getStore();return (c?.root||c)?.owner;}
export function withReadAllowance(allowance,read){
 const c=storage.getStore();if(!c)return read();
 if(!Number.isSafeInteger(allowance)||allowance<1||allowance>PUBLIC_READ_LIMIT)throw Error('Invalid reading allowance');
 const root=c.root||c;
 // Historical queues have their own context and ceiling. A failed log scan
 // cannot consume the requests reserved for the subsequent current valuation.
 return storage.run({env:c.env,root,limit:Math.min(c.limit,root.used+allowance),resources:new Map()},read);
}
export function requestResource(key,create,fallback){
 const c=storage.getStore();if(!c)return fallback();
 if(!c.resources.has(key))c.resources.set(key,create());return c.resources.get(key);
}
export function peerHealth(key){
 // Facts only: no promises, queued reads, timers, responses or request objects.
 if(!storage.getStore())return undefined;
 if(!health.has(key))health.set(key,{verified:new Set(),cooldown:new Map(),failures:new Map(),methodCooldown:new Map(),methodFailures:new Map(),preferred:0});
 if(health.size>64)health.delete(health.keys().next().value);return health.get(key);
}
export function rpcSources(chain,fallback){
 const env=storage.getStore()?.env||process.env,configured=env?.[bindings[chain]];
 if(!configured)return [...fallback];
 let url;try{url=new URL(configured);}catch{throw Error('The configured RPC URL is invalid');}
 if(url.protocol!=='https:'||url.username||url.password||url.hash)throw Error('The configured RPC URL must use HTTPS without user credentials');
 return [...new Set([url.href,...fallback])];
}
export function safeRpcMessage(message){
 let text=String(message||'RPC reading failed');
 const env=storage.getStore()?.env||process.env;
 for(const name of Object.values(bindings)){
  const raw=env?.[name];if(!raw)continue;
  text=text.split(raw).join('[RPC source]');
  try{const url=new URL(raw);for(const part of [...url.pathname.split('/'),...url.searchParams.values()]){
   if(part.length>=8)text=text.split(part).join('[redacted]');
  }}catch{}
 }
 return text.replace(/https?:\/\/[^\s<>"']+/gi,'[RPC source]').slice(0,180);
}
export async function publicReadFetch(input,init){
 const c=storage.getStore();
 if(c){
  const root=c.root||c;
  if(root.used>=c.limit)throw Object.assign(Error('Live reading budget reached; verified history retained'),{code:'DASHBOARD_READ_BUDGET',budgetExhausted:true,retryable:false});
  root.used++;
 }
 try{
  // An unexpected redirect must not send a configured private RPC key elsewhere
  // or consume an uncounted series of platform subrequests.
  return await fetch(input,c?{...init,redirect:'manual'}:init);
 }catch(error){
  if(error?.budgetExhausted)throw error;
  throw Object.assign(Error(safeRpcMessage(error?.message||error)),{name:error?.name||'Error'});
 }
}
