/* Read-only reporting by Malaysia calendar date. */
const day=86400,finite=Number.isFinite,positive=x=>finite(x)&&x>0;
const sum=rows=>rows.reduce((a,v)=>a+v,0);
const cents=x=>Math.round(x*100)/100;
const claims=p=>[...(p.claims||[]),...(p.trading_claims||[])];
export const mytDate=seconds=>new Date((seconds+28800)*1000).toISOString().slice(0,10);
const consecutive=(a,b)=>Date.parse(b)-Date.parse(a)===day*1000;

function interest(a,b,side){
  if(!a||!b||a.error||b.error||!positive(b.loan_usd)||!a.raw||!b.raw||
    a.loan_decimals!==b.loan_decimals||a.loan_token!==b.loan_token)return null;
  const shares=side+'_shares',first=a.raw[shares],last=b.raw[shares];
  if(!/^\d+$/.test(first)||first!==last)return null;
  if(first==='0')return 0;
  const raw=x=>side==='borrow'?BigInt(x.debt):
    BigInt(first)*(BigInt(x.total_supply_assets)+1n)/(BigInt(x.total_supply_shares)+1000000n);
  try{
    const change=raw(b.raw)-raw(a.raw),amount=Number(change)/10**b.loan_decimals*b.loan_usd;
    return change<0n||!finite(amount)?null:amount;
  }catch{return null;}
}
function lendingDeltas(history,add){
  const samples=history?.samples||[];
  for(let i=1;i<samples.length;i++){
    const a=samples[i-1],b=samples[i];
    if(!positive(b?.ts)||!positive(a?.ts)||b.ts<=a.ts)continue;
    const d=add(b.ts);
    for(const side of ['borrow','supply']){
      const key=side+'Usd';
      if(d[key]===null)continue;
      const values=(history.markets||[]).map(m=>interest(a.markets?.find(x=>x.id===m.id),b.markets?.find(x=>x.id===m.id),side));
      d[key]=b.ts-a.ts<=day*1.5&&values.length&&values.every(finite)?(d[key]??0)+sum(values):null;
    }
  }
}

export function earningsDays(book,morpho,history){
  const days=new Map();
  const add=ts=>{
    const date=mytDate(ts);
    if(!days.has(date))days.set(date,{date});
    return days.get(date);
  };
  if(book?.version===9){
    const positions=Object.values(book.positions);
    for(const p of positions){
      if(p.status==='closed'&&positive(p.closed_ts)){
        const d=add(p.closed_ts);
        const pnl=p.frozen?.pnl_usd;
        d.realized=d.realized===null||p.unpriced||p.frozen?.incomplete||!finite(pnl)?null:(d.realized??0)+pnl;
      }
      for(const c of claims(p)){
        if(!positive(c.ts))continue;
        const d=add(c.ts),type=p.chain==='katana'&&p.claims?.includes(c)?'rewards':'paid';
        d[type]=d[type]===null||!finite(c.usd)?null:(d[type]??0)+c.usd;
      }
    }
    // Use successive cumulative token readings. A close replaces the old
    // open mark. Adding the payout a second time would double count fees.
    const marks=new Map();
    for(const s of book.fee_series||[])if(s.pp&&s.pos&&positive(s.ts)&&!s.incomplete&&!Object.keys(s.errors||{}).length)
      marks.set(mytDate(s.ts),s);
    let prev;
    for(const [date,s] of marks){
      const d=add(s.ts);
      const held=positions.filter(p=>p.opened_ts<=s.ts&&(!p.closed_ts||p.closed_ts>s.ts));
      d.open=held.every(p=>finite(s.pp[p.key])&&!p.unpriced)?sum(held.map(p=>s.pp[p.key])):null;
      d.mark=s.ts;
      if(prev&&consecutive(mytDate(prev.ts),date)){
        const amounts={};let valid=s.ts-prev.ts<=1.5*day;
        for(const p of positions){
          if(p.opened_ts>s.ts||p.closed_ts&&p.closed_ts<=prev.ts)continue;
          const start=p.opened_ts>prev.ts?{}:prev.pos[p.key];
          const closed=p.closed_ts&&p.closed_ts<=s.ts;
          const end=closed?p.frozen?.fee_tokens:s.pos[p.key];
          if(!start||!end||p.unpriced||p.frozen?.incomplete){valid=false;break;}
          // Merkl rewards can share a token symbol with trading fees.
          // Skip inseparable readings instead of reporting them as fees.
          if(p.chain==='katana'&&(p.fee_accounting_version!==1||p.fee_accounting_since>prev.ts||
             [p.t0,p.t1].some(k=>p.merkl?.[k]>0))){valid=false;break;}
          for(const token of [p.t0,p.t1]){
            const x=(end[token]??0)-(start[token]??0);
            if(!finite(x)||x< -1e-7)valid=false;
            if(x>1e-8)amounts[token]=(amounts[token]||0)+x;
          }
        }
        if(valid)d.accrued=amounts;
      }
      prev=s;
    }
  }
  lendingDeltas(morpho,add);
  // Portfolio history is sampled at varying hours. Keep both endpoints
  // and attach any owner-confirmed net funding to this exact interval.
  const snapshots=new Map();
  for(const h of history?.data||[]){
    const ts=Date.parse(h.timestamp)/1000;
    if(positive(ts))snapshots.set(mytDate(ts),{ts,total:finite(h.total_usd)&&finite(h.vault_usd)?h.total_usd+h.vault_usd:null});
  }
  let before;
  for(const [date,current] of snapshots){
    const d=add(current.ts);
    if(before&&consecutive(mytDate(before.ts),date)&&positive(before.total)&&finite(current.total)&&current.ts-before.ts<=1.5*day){
      d.from=before.ts;d.to=current.ts;d.start=before.total;
      d.change=cents(current.total-before.total);
      d.flowKey=before.ts+'_'+current.ts;
    }
    before=current;
  }
  return days;
}

export function investmentReturn(d,flows){
  const net=flows?.[d?.flowKey];
  if(!finite(d?.change)||!finite(net)||!positive(d.start))return null;
  const gain=cents(d.change-net);
  return {gain,rate:gain/d.start};
}
