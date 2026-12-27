/* The UNI guide's own public snapshot. Never reads wallets or modifies accounting. */
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readUniPools} from '../api/_uni-reader.mjs';
import {decodePoolCheckpoint,encodePoolCheckpoint} from '../api/_uni-pool-checkpoint.mjs';
import {validateUniSnapshot,mergeUniSnapshots} from '../uni-core.mjs';
import {uniRefreshDue} from './uni-health.mjs';

export async function updateUniPools(root,{read=readUniPools,now=Date.now,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),scheduled=false}={}){
  const file=resolve(root,'uni-pools.json'),checkpoint=resolve(root,'uni-bnb-logs.json'),baseFile=resolve(root,'uni-base-logs.json');
  const saved=validateUniSnapshot(JSON.parse(readFileSync(file,'utf8')));
  const poolLogCache=existsSync(checkpoint)?decodePoolCheckpoint(JSON.parse(readFileSync(checkpoint,'utf8'))):new Map();
  const basePoolLogCache=existsSync(baseFile)?decodePoolCheckpoint(JSON.parse(readFileSync(baseFile,'utf8')),8453):new Map();
  if(scheduled&&!uniRefreshDue('pools',saved,now())&&saved.pools.every(p=>{
    const entry=(p.chain==='base'?basePoolLogCache:poolLogCache).get(p.pool);
    return entry?.end===p.block&&entry.tip.hash===p.blockHash;
  }))return saved;
  // Allow a second pass after a slow initial day scan. Leave time for
  // validating and saving the snapshot before the workflow timeout.
  const deadline=now()+390000;
  let merged=saved;
  for(let pass=0;pass<4;pass++){
    // A retry never rescans a healthy chain or advances its source time.
    let onlyChains;
    if(pass){
      const wait=12000*pass;
      onlyChains=merged.chains.filter(c=>c.remainingPoolBlocks>0||['rate_limited','log_range_limit','budget_exhausted',
        'timeout','source_http_400','source_http_403','source_unavailable'].includes(c.historyReason)).map(c=>c.key);
      if(!onlyChains.length||now()+wait+45000>=deadline)break;
      await sleep(wait);
    }
    const next=validateUniSnapshot(await read({saved:merged,poolLogCache,basePoolLogCache,currentTimeoutMs:20000,
      historyTimeoutMs:Math.min(200000,deadline-now()-20000),archiveTimeoutMs:20000,maxHistoryRequests:600,
      ...(onlyChains?{onlyChains}:{})}));
    merged=validateUniSnapshot(mergeUniSnapshots(merged,next));
    writeFileSync(checkpoint,JSON.stringify(encodePoolCheckpoint(poolLogCache))+'\n');
    writeFileSync(baseFile,JSON.stringify(encodePoolCheckpoint(basePoolLogCache,8453))+'\n');
    writeFileSync(file,JSON.stringify(merged,null,2)+'\n');
    console.log('UNI snapshot: '+merged.chains.map(c=>{
      const reason=c.historyReason||c.reason;
      const progress=c.remainingPoolBlocks?`, ${c.remainingPoolBlocks} blocks left`:'';
      return `${c.name} ${c.status}${reason?' ('+reason+')':''}, ${merged.pools.filter(p=>p.chain===c.key).length} recorded pools${progress}`;
    }).join(' · '));
  }
  return merged;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await updateUniPools(resolve(dirname(fileURLToPath(import.meta.url)),'..'),{scheduled:process.env.UNI_SCHEDULED==='true'});
