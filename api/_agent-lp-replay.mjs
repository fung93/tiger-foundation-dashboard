/* One observation per closed LP, keeping deposits and claim-time prices from
   LP Book. The rule is fixed before replay. Never train on an overlapping close. */
const finite=Number.isFinite;
const sum=(rows,f)=>rows.reduce((n,row)=>n+f(row),0);
const day=ts=>Math.floor((ts+28800000)/86400000);
const address=value=>typeof value==='string'&&/^0x[0-9a-f]{40}$/i.test(value);
export const marketKey=(chain,pool)=>chain+':'+pool.toLowerCase();
function signal(rows){
  // Pool-days prevent several NFTs closed together counting as independent evidence.
  const days=new Set(rows.map(row=>day(row.end))).size;
  const edge=sum(rows,row=>row.edge),cost=sum(rows,row=>row.capital);
  return {count:rows.length,days,edgeUsd:edge,edgePct:cost?100*edge/cost:null,
    tilt:days<3?'unrated':edge>0?'positive':'caution'};
}
export function verifiedCloses(rows=[],now=Date.now()){
  const history=[],seen=new Set();
  for(const r of rows){
    const c=r?.comparison,start=Date.parse(r?.opened),end=Date.parse(r?.closed);
    if(!r?.chain||!address(r.contract)||!address(r.wallet_address)||!(address(r.pool)||r.kind==="fables"&&/^0x[0-9a-f]{64}$/i.test(r.pool))||!r.id||
      r.incomplete!==false||c?.available!==true||c.complete!==true||!(start<end&&end<=now)||
      ![r.net_usd,r.fee_usd,r.cost_usd,c.difference_usd,c.hold_usd,c.lp_outcome_usd].every(finite)||
      r.cost_usd<=0||c.hold_usd<0||Math.abs(c.lp_outcome_usd-c.hold_usd-c.difference_usd)>.031)continue;
    const id=[r.chain,r.contract,r.wallet_address,r.id].join(':').toLowerCase();
    if(seen.has(id))continue;
    seen.add(id);
    history.push({row:r,key:marketKey(r.chain,r.pool),start,end,edge:c.difference_usd,capital:r.cost_usd,
      net:r.net_usd,income:r.fee_usd});
  }
  return history.sort((a,b)=>a.start-b.start);
}
export function replayClosed(rows=[],now=Date.now()){
  const history=verifiedCloses(rows,now);
  const test=[];
  for(const row of history){
    const past=history.filter(r=>r.key===row.key&&r.end<row.start);
    const lesson=signal(past);
    if(lesson.tilt==='unrated')continue;
    // Frozen comparison of the same deposit schedule. Holding has zero excess over holding.
    const lp=lesson.tilt==='positive';
    test.push({lp,edge:row.edge,selected:lp?row.edge:0});
  }
  const groups={};
  for(const key of new Set(history.map(r=>r.key)))groups[key]=signal(history.filter(r=>r.key===key));
  return {count:history.length,excluded:rows.length-history.length,groups,
    incomeUsd:sum(history,r=>r.income),bookNetUsd:sum(history,r=>r.net),edgeUsd:sum(history,r=>r.edge),
    beatHold:history.filter(r=>r.edge>0).length,
    test:{count:test.length,lp:test.filter(r=>r.lp).length,hold:test.filter(r=>!r.lp).length,
      selectedEdgeUsd:test.length?sum(test,r=>r.selected):null,
      alwaysLpEdgeUsd:test.length?sum(test,r=>r.edge):null,
      vsAlwaysLpUsd:test.length?sum(test,r=>r.selected-r.edge):null}};
}
