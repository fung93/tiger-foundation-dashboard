// Roll forward public pool observations independently of all wallet accounting.
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {validateUniSnapshot} from '../uni-core.mjs';
import {poolKey,validSeries} from '../uni-forecast.mjs';

export const emptyHistory=()=>({version:1,pools:{}});
export function appendSnapshot(history,snapshot){
  validateUniSnapshot(snapshot);
  if(history?.version!==1||!history.pools||Array.isArray(history.pools)||typeof history.pools!=='object'||
     !Object.values(history.pools).every(validSeries))throw Error('Invalid UNI market history');
  for(const p of snapshot.pools){
    // Trading totals can be partial even with a verified, current quote.
    const source=snapshot.chains.find(c=>c.key===p.chain);
    const partial=p.status==='partial'&&source?.quoteComplete&&source.at===p.at&&source.block===p.block;
    if(p.retained||!(p.status==='fresh'||partial)||!/^0x[0-9a-f]{64}$/i.test(p.blockHash)||!(p.activeLiquidity>0)||
      p.chainId!==({base:8453,bnb:56})[p.chain]||!Number.isSafeInteger(p.fee)||p.fee<=0)continue;
    const row=[p.at,p.block,p.tick,p.activeLiquidity],g=p.feeWindow;
    if(g?.method==='fee_growth'&&g.verified===true&&g.toTs===p.at&&g.toBlock===p.block&&g.fromBlock>0&&g.fromBlock<p.block)
      row.push(g.perL0Day,g.perL1Day);
    const key=poolKey(p),rows=history.pools[key]??=[],last=rows.at(-1);
    if(last&&(p.at<=last[0]||p.block<=last[1])){
      if(last.length===4&&row.length===6&&last.every((v,i)=>v===row[i]))rows[rows.length-1]=row;
      continue;
    }
    if(!validSeries([row]))throw Error('Invalid UNI observation');
    history.pools[key]=[...rows.filter(r=>p.at-r[0]<=31*86400),row].slice(-1024);
  }
  return history;
}

const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:16*1024*1024}).trim();
export const archived=(rev,path)=>JSON.parse(git('show',rev+':'+path));
export function revisions(path){
  return git('log','--first-parent','--reverse','--format=%ct %H','HEAD','--',path).split('\n')
    .filter(Boolean).map(line=>{const [at,rev]=line.split(' ');return {at:Number(at),rev};});
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const path='uni-pool-history.json',read=name=>JSON.parse(readFileSync(name,'utf8'));
  const bootstrap=process.argv.includes('--bootstrap'),history=bootstrap?emptyHistory():read(path);
  if(bootstrap){
    if(git('rev-parse','--is-shallow-repository')!=='false')throw Error('Full pool archive required');
    for(const {rev} of revisions('uni-pools.json'))appendSnapshot(history,archived(rev,'uni-pools.json'));
  }
  appendSnapshot(history,read('uni-pools.json'));
  writeFileSync(path,JSON.stringify(history)+'\n');
  console.log('UNI pool history samples',Object.values(history.pools).map(rows=>rows.length));
}
