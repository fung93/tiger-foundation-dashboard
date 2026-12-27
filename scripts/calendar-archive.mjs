/* Rebuild only the additional daily breakdown from committed snapshots.
   The original UTC chart and all on-chain ledgers remain untouched. */
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {recordCalendarDay} from '../earnings-core.mjs';

const cwd=fileURLToPath(new URL('../',import.meta.url));
const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:16*1024*1024});
const path=new URL('../history.json',import.meta.url);
const history=JSON.parse(readFileSync(path,'utf8'));
for(const sha of git('log','--reverse','--format=%H','--diff-filter=AM','HEAD','--','data.json').trim().split(/\s+/)){
  recordCalendarDay(history,JSON.parse(git('show',sha+':data.json')));
}
if(!Object.keys(history.calendar||{}).length)throw Error('No dated vault snapshots');
writeFileSync(path,JSON.stringify(history,null,2)+'\n');
console.log(Object.keys(history.calendar).length+' days with wallet and DeFi balances.');
