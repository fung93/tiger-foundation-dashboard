/* Public read-only pool data. Fixed networks/contracts; no user-supplied URLs. */
import {openPoolCheckpoint} from './_uni-pool-checkpoint.mjs';
import {readUniPools} from './_uni-reader.mjs';
import {handleUniTrades} from './_uni-trades.mjs';
import {handleUniStrategy} from './_uni-strategy.mjs';
import {handleUniLive,rememberUniHistory} from './_uni-live.mjs';
import {readFile} from 'node:fs/promises';
import {emptyUniSnapshot,validateUniSnapshot,mergeUniSnapshots} from '../uni-core.mjs';
import {createLiveCache} from './_live-cache.mjs';
const readHistory=createLiveCache({ttlMs:30000,complete:result=>result.complete});
export default async function handler(req,res){
  if(!['GET','HEAD'].includes(req.method||'GET')){res.setHeader('allow','GET, HEAD');return res.status(405).json({error:'Read-only endpoint'});}
  if(await handleUniLive(req,res))return;
  if(await handleUniTrades(req,res))return;
  if(await handleUniStrategy(req,res))return;
  const query=req.query||Object.fromEntries(new URL(req.url||'/','https://dashboard.invalid').searchParams);
  if(query.chain!==undefined&&!['base','bnb'].includes(query.chain))return res.status(400).json({error:'Choose Base or BNB Chain.'});
  const result=await readHistory(query.chain||'all',async()=>{
    let saved;try{saved=validateUniSnapshot(JSON.parse(await readFile(new URL('../uni-pools.json',import.meta.url),'utf8')));}catch{saved=emptyUniSnapshot();}
    const baseline=query.chain?{...saved,chains:saved.chains.filter(c=>c.key===query.chain),pools:saved.pools.filter(p=>p.chain===query.chain)}:saved;
    const checkpoint=query.view===undefined?await openPoolCheckpoint(req,undefined,query.chain||'bnb'):null;
    const view=mergeUniSnapshots(baseline,await readUniPools({saved,[query.chain==='base'?'basePoolLogCache':'poolLogCache']:checkpoint?.cache,...(query.chain?{onlyChains:[query.chain]}:{})}));
    // A cache outage cannot invalidate a verified reading.
    if(checkpoint)await checkpoint.save().catch(()=>{});
    const requested=view.chains.filter(c=>!query.chain||c.key===query.chain);
    const available=requested.some(c=>c.status!=='unavailable');
    const complete=available&&requested.every(c=>c.status==='fresh'&&c.quoteComplete)
      &&view.pools.every(p=>p.status==='fresh'&&!p.tradingRetained&&!p.feeHistoryRetained);
    return {view,available,complete};
  });
  const value=result.view;
  rememberUniHistory(value);
  res.setHeader('cache-control',result.complete?'public, s-maxage=30, stale-while-revalidate=30':'no-store');
  return res.status(result.available?200:503).json(value);
}
