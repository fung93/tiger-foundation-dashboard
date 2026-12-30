// Stored with the risk reading under the owner lease. A stale or missing
// measurement cannot resolve an existing warning.
export const INBOX='watch:inbox';
export function updateInbox(prior,reading){
  const {risk,at,alerts,revision}=reading;
  let seq=prior?.seq||0;
  const items=[...(prior?.items||[])],previous=prior?.active||{},active={};
  const publish=item=>items.unshift({...item,id:++seq,at});
  const observe=(key,item)=>{
    active[key]=item;
    if(previous[key]?.kind!==item.kind||previous[key]?.name!==item.name)publish(item);
  };
  if(risk.gaps.length)observe('sources',{kind:'missing',name:risk.gaps.join(', ')});
  for(const l of risk.loans)if(l.breach||l.stressBreach)
    observe('loan:'+l.market,{kind:l.breach?'loan':'stress',name:l.market,health:l.health,stressed:l.stressed});
  if(risk.concentration>=50)observe('pool',{kind:'pool',share:risk.concentration});
  for(const a of alerts)observe((a.kind==='decline'?'apr:':'range:')+a.name,a);
  for(const [key,item] of Object.entries(previous)){
    if(active[key])continue;
    if(risk.gaps.length){active[key]=item;continue;}
    // A rolling yield comparison can expire, or the owner can close the LP.
    // Neither event proves a recovery in APR or range.
    if(prior.revision===revision&&!['decline','near','outside'].includes(item.kind))
      publish({kind:'ended',previous:item.kind,name:item.name});
  }
  return {seq,revision,active,read:prior?.read||0,items:items.slice(0,60)};
}
export function inboxView(inbox){
  const items=inbox?.items||[],read=inbox?.read||0;
  return {items,read,unread:items.filter(item=>item.id>read).length};
}
