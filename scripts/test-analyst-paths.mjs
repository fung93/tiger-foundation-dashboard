/* Replay only archived, same-pool observations. Opening studies use the
   information known at that block. No synthetic missing candles or fee claims. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {poolKey,validSeries} from '../uni-forecast.mjs';
import {priceAtTick} from '../strategy-core.mjs';
import {marketSnapshot,studyBands} from '../api/_agent-opportunities.mjs';
import {openPaper,updatePapers} from '../api/_agent-paper.mjs';
const load=f=>JSON.parse(readFileSync(new URL('../'+f,import.meta.url)));
const {pools}=load('uni-pools.json'),market=load('uni-pool-history.json'),book=load('lpbook.json');
let windows=0,positions=0,comparisons=0,whileHeld=0;
for(const pool of pools){
  const key=poolKey(pool),rows=market.pools[key];
  if(!rows)continue;
  assert(validSeries(rows));
  const matched=Object.values(book.positions).filter(r=>r.chain===pool.chain&&r.pool===pool.pool&&r.fee===pool.fee&&
    r.status==='closed'&&r.opened_ts>=rows[0][0]&&r.closed_ts<=rows.at(-1)[0]);
  positions+=matched.length;
  for(const position of matched){
    // Never borrow a later quote to create an earlier decision. Require
    // at least one subsequent observation before the original LP closed.
    const start=rows.findLastIndex(r=>r[0]<=position.opened_ts),first=rows[start];
    if(!first||first.length!==6||position.opened_ts-first[0]>21600)continue;
    const path=rows.slice(start+1).filter(r=>r[0]<=position.closed_ts);
    if(!path.length)continue;
    const atRow=([at,block,tick,activeLiquidity,perL0Day,perL1Day])=>{
      const price=priceAtTick(tick,pool);
      const sample={...pool,at,block,tick,price,activeLiquidity,sqrtPrice:1.0001**(tick/2),
        feeWindow:{method:'fee_growth',seconds:86400,verified:true,toTs:at,perL0Day,perL1Day}};
      sample['token'+pool.baseIndex]={...pool['token'+pool.baseIndex],usd:price};
      sample['token'+(1-pool.baseIndex)]={...pool['token'+(1-pool.baseIndex)],usd:1};
      return sample;
    };
    const original=atRow(first),quote=marketSnapshot(original);
    const options=studyBands(original,first[0],null,{market:{version:1,pools:{[key]:rows.slice(0,start+1)}}});
    assert.deepEqual(options,studyBands(original,first[0],null,{market}),'Future samples cannot change the opening choice');
    if(!options.length)continue;
    const item=openPaper({options,key:quote.key,pair:'UNI'},quote,{id:position.key,policyVersion:0});
    let {state}=updatePapers(null,{},quote.observed,0);
    state.active.push(item);
    // Continue paper marks after the real close, never label them as held.
    for(const point of rows.slice(start+1)){
      const q=marketSnapshot(atRow(point));
      const next=updatePapers(state,{[q.key]:q},q.observed,0);
      for(const mark of next.completed)if(!mark.missed){
        assert(mark.alternatives.every(a=>Number.isFinite(a.principal)));comparisons++;if(point[0]<=position.closed_ts)whileHeld++;
      }
      state=next.state;
    }
    windows++;
  }
}
assert(windows>0&&comparisons>0);
console.log('Recorded UNI histories · closed positions within history',positions,'usable opening studies',windows,'covered horizon marks',comparisons,'within the actual holding period',whileHeld);
