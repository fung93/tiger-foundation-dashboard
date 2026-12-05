/* Compare the compact query with the four original event filters, including
   transfers between tracked wallets and stake/unstake transactions. */
import assert from 'node:assert/strict';
import {fablesWindowLogs,FABLES,pad,hx} from '../api/_core.mjs';
let checks=0;const eq=(a,b,note)=>{assert.deepEqual(a,b,note);checks++;};
const topic={transfer:'0x1b3d7edb2e9c0b0e7c525b20aaaef0f5940d2ed71663c7d39266ecafac728859',
 claim:'0xd49b328847f240dd41d9f8a97b5334cb8d06f55e51ce78bacd364d5c62136d77',
 stake:'0x5f1526e127c2ae64abea3117909f2c3ba68d66b293ec1256c0c0025cf7ade21a',
 unstake:'0x3f58555a19e04d0ac05f036e483136cdab4628e29210be59809a5184983057b6'};
const a='0x'+pad('1'),b='0x'+pad('2'),outside='0x'+pad('3'),id='0x'+pad('7'),owners=[a,b];
const event=(type,who,to,n,tx=n)=>({address:FABLES.ramp,topics:type===topic.transfer?[type,who,to,id]:[type,who,id],
 blockNumber:hx(100+n),logIndex:hx(n),transactionHash:'0x'+pad(tx.toString(16)),data:'0x'});
const rows=[event(topic.transfer,outside,a,1),event(topic.transfer,a,outside,2),event(topic.transfer,a,b,3),
 event(topic.transfer,b,b,4),event(topic.claim,a,null,5),event(topic.stake,a,null,6),event(topic.transfer,a,outside,7,6),
 event(topic.unstake,b,null,8),event(topic.transfer,outside,b,9,8),event(topic.claim,outside,null,10)];
const matches=(log,topics)=>topics.every((filter,i)=>filter==null||(Array.isArray(filter)?filter:[filter]).includes(log.topics[i]));
const queries=[];
const readRpc=async(_url,method,[filter])=>{
 queries.push(filter);eq(method,'eth_getLogs','Only read-only logs are requested');
 return rows.filter(log=>matches(log,filter.topics));
};
const result=await fablesWindowLogs({rpc:'fixture'},100,200,owners,readRpc);
eq(queries.length,2,'Robinhood uses two complete filtered queries instead of four');
eq(queries.every(q=>q.address===FABLES.ramp&&q.fromBlock==='0x64'&&q.toBlock==='0xc8'),true,'Both queries retain the exact contract and inclusive interval');
const reference={tin:rows.filter(l=>matches(l,[topic.transfer,null,owners])),tout:rows.filter(l=>matches(l,[topic.transfer,owners])),
 claimed:rows.filter(l=>matches(l,[topic.claim,owners])),stk:rows.filter(l=>matches(l,[[topic.stake,topic.unstake],owners]))};
eq(result,reference,'All incoming, outgoing, fee-claim and staking sets are identical to the original four filters');
const events=sets=>{
 const staking=new Set(sets.stk.map(l=>l.transactionHash));
 return sets.tin.filter(l=>!staking.has(l.transactionHash)).map(l=>[l.logIndex,'in',l.topics[2]])
 .concat(sets.tout.filter(l=>!staking.has(l.transactionHash)).map(l=>[l.logIndex,'out',l.topics[1]]),sets.claimed.map(l=>[l.logIndex,'claim',l.topics[1]]))
 .sort((x,y)=>Number(x[0])-Number(y[0]));
};
eq(events(result),events(reference),'Accounting directions and stake exclusions remain identical');
eq(events(result).filter(e=>e[0]===hx(3)).length,2,'An owner-to-owner transfer retains both sides');
eq(events(result).filter(e=>[hx(7),hx(9)].includes(e[0])).length,0,'Stake share movements are still excluded from capital');
for(const mutation of [l=>({...l,removed:true}),l=>({...l,address:'0x'+pad('8').slice(24)}),l=>({...l,blockNumber:hx(99)}),
 l=>({...l,topics:[topic.transfer,outside,outside,id]}),l=>({...l,topics:[topic.claim,a,id]})]){
 let calls=0;await assert.rejects(()=>fablesWindowLogs({rpc:'fixture'},100,200,owners,async()=>++calls===1?[mutation(rows[0])]:[]),/Unverified/);checks++;
}
await assert.rejects(()=>fablesWindowLogs({rpc:'fixture'},100,200,owners,async()=>null),/Incomplete/);checks++;
console.log('Fables compact log filters, complete intervals and unchanged event attribution: '+checks+' assertions passed.');
