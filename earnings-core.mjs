/* Balance snapshots and receipts are independent. A fee collection transfers
   value into the wallet. Adding it to the balance change would count it twice. */
const amount=n=>Number.isFinite(n)&&n>=0;
const cents=n=>Math.round(n*100)/100;
const DAY=86400;
export const mytDate=ts=>new Date((ts+28800)*1000).toISOString().slice(0,10);

// Keep the latest complete pair per Malaysian day, separately from the UTC
// chart, which replaces its previous observation during the same UTC day.
export function recordCalendarDay(history,data){
  const vault=data?.vault,ts=Date.parse(data?.last_updated)/1000,at=Date.parse(vault?.at)/1000;
  if(!vault?.complete||!Number.isFinite(ts)||!Number.isFinite(at)||Math.abs(ts-at)>300||
    ![data.onchain_usd,data.total_usd,vault.wallet_usd,vault.total_usd].every(amount)||
    data.total_usd<data.onchain_usd||vault.total_usd<vault.wallet_usd)return;
  const date=mytDate(ts),rows=history.calendar??={};
  if(rows[date]?.ts>=ts)return;
  const wallet=cents(data.onchain_usd+vault.wallet_usd);
  rows[date]={ts,wallet,defi:cents(data.total_usd+vault.total_usd-wallet)};
}

// Katana's ordinary claims are incentives. The fee calendar and private
// agent must agree on which receipts represent trading fees.
export function tradingReceipts(position){
  return (position.chain==='katana'?position.trading_claims:position.claims)??[];
}

function feeDays(book,claims){
  const fees=new Map(),coverage=book?.runs?.at(-1);
  if(book?.version!==9||!book.positions||!coverage?.ts)return fees;
  function add(date,usd){
    const prev=fees.get(date);
    fees.set(date,prev===null||!amount(usd)?null:(prev??0)+usd);
  }
  const covered=new Set();
  for(const p of Object.values(book.positions)){
    for(const entry of tradingReceipts(p))if(entry.ts>0){
      const date=mytDate(entry.ts);
      covered.add(p.chain+date);
      add(date,entry.usd);
    }
  }
  // The main wallet's older fee ledger also covers Arc and predates LP
  // Book. Never stack its per-chain total on top of individual receipts.
  const archive=claims?.tz==='UTC+8'?claims.lp_fees?.days:null;
  if(archive)for(const [date,row] of Object.entries(archive)){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date))continue;
    for(const chain of ['arc','katana','robinhood']){
      if(Object.hasOwn(row,chain)&&!covered.has(chain+date))add(date,row[chain]);
    }
  }
  const through=mytDate(coverage.ts);
  const current=!Object.keys(coverage.errors||{}).length&&!Object.values(coverage.behind||{}).some(n=>n>0);
  const start=book.started?.ts;
  if(archive&&start>0&&start<=coverage.ts&&coverage.ts-start<3660*DAY){
    for(let ts=start;ts<coverage.ts+DAY;ts+=DAY){
      const date=mytDate(ts);
      if(date<=through&&(date<through||current)&&!fees.has(date))fees.set(date,0);
    }
  }
  if(!current)fees.delete(through);
  return fees;
}

export function earningsDays(book,claims,history){
  const readings=new Map(),days=new Map(),fees=feeDays(book,claims);
  for(const [date,s] of Object.entries(history?.calendar||{})){
    if(!Number.isFinite(s?.ts)||s.ts<=0||s.ts>1e11||mytDate(s.ts)!==date||!amount(s.wallet)||!amount(s.defi))continue;
    readings.set(date,s);
  }
  // Never replace a balance with its delta while computing the following day.
  // Keep a missing comparison distinct from a verified zero movement.
  for(const [date,s] of readings){
    const prev=readings.get(mytDate(s.ts-DAY)),day={ts:s.ts};
    if(prev){
      day.wallet=cents(s.wallet-prev.wallet);
      day.defi=cents(s.defi-prev.defi);
      day.change=cents(day.wallet+day.defi);
    }
    days.set(date,day);
  }
  for(const [date,paid] of fees){
    if(!days.has(date)&&!(paid>0))continue;
    if(!days.has(date))days.set(date,{});
    days.get(date).paid=paid;
  }
  return days;
}
