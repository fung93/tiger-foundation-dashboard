/* -32005 is used for both quotas and ranges. Its code alone cannot justify
   recursively splitting a query and spending the entire history budget. */
import assert from 'node:assert/strict';
import {UNI_CHAINS} from '../api/_uni-config.mjs';
import {CFG,pad} from '../api/_core.mjs';
import {uniLogRangeError} from '../api/_uni-reader.mjs';
import {createUniTransferBatch} from '../api/_uni-transfers.mjs';
import {TRANSFER} from '../uni-trade-core.mjs';
let n=0;const eq=(a,b,note)=>{assert.deepEqual(a,b,note);n++;};
eq(uniLogRangeError({message:'limit exceeded',rpcCode:-32005}),false,'An ambiguous quota code does not prove an oversized block interval');
eq(uniLogRangeError({message:'query exceeds 10000 logs',rpcCode:-32005}),true,'An explicit result-range limit remains splittable');
eq(uniLogRangeError({message:'rate limit exceeded',rpcCode:-32005}),false,'Rate limits remain provider failures');
eq(uniLogRangeError({message:'log request limit exceeded',rpcCode:-32005}),false,'Per-request quotas cannot be mistaken for block ranges');
const primary='https://limited.publicnode.test',backup='https://healthy.logs.test',chain={...UNI_CHAINS.base,key:'limit-fixture',rpcs:[primary,backup]};
let badBatches=0,badSingles=0,goodReads=0;
const read=createUniTransferBatch(chain,{timeoutMs:1000,requestTimeoutMs:100,maxRequests:30,fetcher:async(url,options)=>{
 const q=JSON.parse(options.body);
 if(!Array.isArray(q)&&q.method==='eth_chainId')return Response.json({id:q.id,result:'0x2105'});
 if(url===primary){if(Array.isArray(q))badBatches++;else badSingles++;
  return Response.json(Array.isArray(q)?q.map(item=>({id:item.id,error:{code:-32005,message:'limit exceeded'}})):{id:q.id,error:{code:-32005,message:'limit exceeded'}});
 }
 goodReads++;return Response.json(q.map(item=>({id:item.id,result:[]})));
}});
const filter={address:chain.uni.address,topics:[TRANSFER,null,CFG.wallets.map(w=>'0x'+pad(w.address))],fromBlock:'0x1',toBlock:'0xc350'};
eq(await read([filter]),[[]],'The archive reader can fail over to a working source');
eq(badBatches,1,'The limited provider receives one complete attempt');eq(badSingles,0,'Ambiguous quota failures cannot expand into thousands of tiny queries');eq(goodReads,1,'The same complete interval reaches the healthy provider');
let limitedLogs=0;
const pool=globalThis.TigerRpc.createPool({urls:[primary,backup],chainId:8453,paceMs:0,timeoutMs:100,totalTimeoutMs:1000,fetch:async(url,options)=>{
 const q=JSON.parse(options.body);if(q.method==='eth_chainId')return Response.json({result:'0x2105'});
 if(url===primary){limitedLogs++;return Response.json({error:{code:-32005,message:'log request limit exceeded'}});}
 return Response.json({result:[]});
}});
eq(await pool('eth_getLogs',[filter]),[],'The shared portfolio transport also fails over for log quotas');
eq(limitedLogs,1,'The common reader avoids recursive quota retries');
console.log('Ambiguous RPC quota codes, safe log splitting and archive failover: '+n+' assertions passed.');
