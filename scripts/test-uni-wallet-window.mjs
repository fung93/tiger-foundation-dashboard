/* Replay the observed BNB gaps under Cloudflare's actual read ceiling.
   All RPCs below are local fixtures, including the failed second direction. */
import assert from 'node:assert/strict';
import {advanceUniTradeFeed,emptyUniTradeBook,uniTradeFeedView} from '../api/_uni-trades.mjs';
import {publicReadStats,withPublicReadContext} from '../api/_read-context.mjs';
import {UNI_CHAINS} from '../api/_uni-config.mjs';
import {TRANSFER} from '../uni-trade-core.mjs';

const real={fetch:globalThis.fetch,timer:globalThis.setTimeout,now:Date.now};
const start=140000000,hex=n=>'0x'+n.toString(16),hash=n=>'0x'+n.toString(16).padStart(64,'0');
let clock=real.now(),end,intervals,cap,failAbove,capInboundOnly,reorg,denyOr;
function reset(gap){
  end=start+gap;intervals=[];cap=5000;failAbove=Infinity;reorg=false;denyOr=false;capInboundOnly=false;
  const b=emptyUniTradeBook();
  b.chains.bnb={chainId:56,uni:UNI_CHAINS.bnb.uni.address,startBlock:start-100,cursor:start,
    cursorHash:hash(start),head:start,ts:Math.floor(clock/1000)-3600,recentStart:start-100,
    recentCursor:start,recentHash:hash(start),recentOpeningUni:{combined:'0'}};
  return b;
}
async function scan(input){
  return withPublicReadContext({},async()=>{
    const v=await advanceUniTradeFeed(input,{onlyChains:['bnb']});
    const count=publicReadStats().used;
    assert(count<=46);
    return {...v,count,coverage:uniTradeFeedView(v).coverage.bnb};
  });
}
try{
  Date.now=()=>clock;
  globalThis.setTimeout=(fn,ms,...args)=>{
    if(ms<=1100){clock+=ms;return real.timer(fn,0,...args);}
    return real.timer(fn,ms,...args);
  };
  globalThis.fetch=async(url,{body})=>{
    const q=JSON.parse(body);
    // This endpoint accepts individual requests only, even on a long scan.
    if(Array.isArray(q))return new Response(null,{status:400});
    const result=value=>Response.json({id:q.id,result:value});
    if(q.method==='eth_chainId')return result('0x38');
    if(q.method==='eth_getBlockByNumber'){
      const n=q.params[0]==='latest'?end:Number(q.params[0]);
      return result({number:hex(n),timestamp:hex(Math.floor(clock/1000)),hash:hash(n+(reorg&&n===start?1:0))});
    }
    assert.equal(q.method,'eth_getLogs');
    const f=q.params[0],a=Number(f.fromBlock),b=Number(f.toBlock),dir=f.topics[1]===null?2:1;
    assert.equal(f.address,UNI_CHAINS.bnb.uni.address);assert.equal(f.topics[0],TRANSFER);
    if(dir===2&&b>failAbove)return new Response(null,{status:503});
    if(denyOr&&Array.isArray(f.topics[dir]))return new Response(null,{status:400});
    if(b-a+1>cap&&(!capInboundOnly||dir===2))return Response.json({id:q.id,error:{code:-32005,message:'block range exceeded'}});
    intervals.push([dir,a,b]);
    return result([]);
  };
  for(const gap of [12381,9352,50000]){
    const input=reset(gap),v=await scan(input);
    assert.equal(v.complete,true);assert.equal(v.coverage.remainingBlocks,0);
    assert.equal(input.chains.bnb.recentCursor,start);
    for(const dir of [1,2]){
      let cursor=start;
      for(const [,a,b] of intervals.filter(r=>r[0]===dir)){assert.equal(a,cursor+1);cursor=b;}
      assert.equal(cursor,end);
    }
    console.log('BNB verified both directions for',gap,'blocks in',v.count,'upstream calls');
  }
  const asymmetric=reset(16381);capInboundOnly=true;
  const shorter=await scan(asymmetric);
  assert(shorter.complete);assert.deepEqual(intervals.slice(0,3),[[1,start+1,end],[1,start+1,start+5000],[2,start+1,start+5000]]);
  const late=reset(12381);failAbove=start+5000;
  const interrupted=await scan(late);
  assert.equal(interrupted.book.chains.bnb.recentCursor,start+5000);
  assert(!interrupted.coverage.current);assert.equal(interrupted.coverage.remainingBlocks,7381);
  intervals=[];failAbove=Infinity;
  const resumed=await scan(interrupted.book);
  assert(resumed.complete);assert.equal(intervals[0][1],start+5001);
  const split=reset(630);denyOr=true;
  assert((await scan(split)).complete);assert.deepEqual(intervals.map(i=>i[0]),[1,1,2,2]);
  const changed=reset(100);reorg=true;
  assert(!(await scan(changed)).complete);assert.equal(intervals.length,0);
}finally{Date.now=real.now;globalThis.fetch=real.fetch;globalThis.setTimeout=real.timer;}
