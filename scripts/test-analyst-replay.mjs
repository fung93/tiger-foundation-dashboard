import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {bookView} from '../api/_core.mjs';
import {replayClosed} from '../api/_agent-lp-replay.mjs';
const book=JSON.parse(readFileSync(new URL('../lpbook.json',import.meta.url)));
const rows=bookView(book,{rows:[],prices:{},merkl:{},errors:{},behind:{}}).alltime.history;
const result=replayClosed(rows,Infinity);
assert(result.count>0&&result.test.count>0);
assert.equal(result.count+result.excluded,rows.length);
assert.equal(replayClosed([...rows,...rows],Infinity).count,result.count);
assert.deepEqual(replayClosed(rows.toReversed(),Infinity).test,result.test);
const first=rows[0],pattern=(start,end,n,edge)=>({...first,id:String(n),opened:new Date(start*86400000).toISOString(),
 closed:new Date(end*86400000).toISOString(),comparison:{complete:true,available:true,hold_usd:100,lp_outcome_usd:100+edge,difference_usd:edge}});
const history=[pattern(1,2,1,-2),pattern(3,4,2,-2),pattern(5,6,3,-2),pattern(7,9,4,10),pattern(8,10,5,-5)];
assert.deepEqual(replayClosed(history).test,{count:2,lp:0,hold:2,selectedEdgeUsd:0,alwaysLpEdgeUsd:5,vsAlwaysLpUsd:-5});
assert.equal(replayClosed(history,8*86400000).test.count,0);
assert.equal(replayClosed([{...first,incomplete:true},{...first,comparison:null}]).count,0);
console.log(JSON.stringify({...result,groups:undefined,pools:Object.keys(result.groups).length}));
