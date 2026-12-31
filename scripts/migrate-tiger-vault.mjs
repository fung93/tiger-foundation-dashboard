// One-time, offline conversion of the three independent checkpoints. Verify
// the old owner's closing receipts before changing any live wallet or cursor.
// Run only against the last pre-migration checkout. Already converted books
// are never rewound on subsequent runs.
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {ACTIVE_WALLETS,PRIOR_WALLETS,FORMER_VAULT,VAULT_WALLET,VAULT_CHANGE,
  OLD_THROUGH,VAULT_RECEIPTS,vaultReceipt,migratedVault} from '../vault-config.mjs';
import {validateUniStrategy,replayUniStrategy} from '../uni-strategy-core.mjs';
import {validateUniTradeBook} from '../uni-trade-core.mjs';
import {UNI_CHAINS} from '../api/_uni-config.mjs';

export function prepareVault(lpSource,strategySource,tradeSource){
 const [lp,cash,trade]=structuredClone([lpSource,strategySource,tradeSource]);
 if([lp,cash,trade].every(migratedVault))return {lp,cash,trade};
 for(const book of [lp,cash,trade])assert.deepEqual(book.wallets,PRIOR_WALLETS);
 validateUniStrategy(cash);
 validateUniTradeBook(trade,UNI_CHAINS,PRIOR_WALLETS);
 const end=OLD_THROUGH.base,nft=lp.positions['base:7070560'];
 assert(nft.status==='closed'&&nft.closed_block===end&&nft.wallet===FORMER_VAULT);
 assert(!Object.values(lp.positions).some(p=>p.status==='open'&&p.wallet===FORMER_VAULT));
 assert(!lp.events.some(e=>e.chain==='base'&&e.block>end),'Reconcile newer Base LP events before resuming');
 const close=cash.events.find(e=>e.chain==='base'&&e.block===end&&
   e.hash==='0x8893586ca7f93885eb9a049bbaeba7edff8c9dcb63d9a867246b2bc4c7870287');
 assert(close?.lp.some(op=>op.kind==='collect'&&op.id==='7070560'&&op.recipient===FORMER_VAULT));
 const receipts=VAULT_RECEIPTS.map(r=>cash.events.find(e=>e.hash===r.hash));
 assert(receipts.every(vaultReceipt),'Both full-address transfer proofs are required');
 assert(!cash.events.some(e=>e.block>end&&!vaultReceipt(e)&&(e.trade||e.lp.length||
  e.moves.some(m=>m.to!==FORMER_VAULT||m.token!==VAULT_RECEIPTS[1].token||BigInt(m.raw)>100n))),
  'Unexpected post-transfer activity requires review');
 for(const book of [lp,cash,trade]){book.wallets=[...ACTIVE_WALLETS];book.vaultChange=VAULT_CHANGE;}
 // Preserve the old NFT and its movements. Replay all subsequent Base mints
 // with the new wallet from the last verified close, even on a cold Worker.
 lp.last_block.base=end;
 const prior=lp.runs.at(-1);
 if(prior)prior.behind={...prior.behind,base:lpSource.last_block.base-end};
 // New ownership must not inherit the previous wallet's nonce or quote.
 // The close receipt establishes the final LP return on the old UNI feed.
 const s=trade.chains.base;
 assert(s.recentCursor>=77422502&&s.transferCursor<end&&s.recentStart<=end);
 assert(!trade.trades.some(t=>t.block>OLD_THROUGH[t.chain]));
 const returned=close.moves.find(m=>m.token===VAULT_RECEIPTS[0].token&&m.to===FORMER_VAULT);
 assert(returned&&close.prices[nft.key]>0);
 trade.flows=trade.flows.filter(f=>f.chain!=='base'||f.block<=end);
 if(!trade.flows.some(f=>f.id===close.id)){
  const {id,chain,hash,block,blockHash,index,ts}=close;
  trade.flows.push({id,returnPriceUsd:close.prices[nft.key],chain,hash,block,blockHash,index,ts,
    raw:returned.raw,uni:Number(returned.raw)/1e18,kind:'lp_return',collections:[{id:'7070560'}]});
 }
 s.recentCursor=end;s.recentHash=close.blockHash;
 if(s.head<end){s.head=end;s.ts=close.ts;}
 if(s.cursor>end){s.cursor=end;s.cursorHash=close.blockHash;}
 // Later old-wallet jobs must never skip an interval on either chain.
 const bnb=trade.chains.bnb,bnbEnd=OLD_THROUGH.bnb;
 const bnbHash='0xe660429677e005bd881721d7e669ceef0ae2d3d0651a90b3ab509c7e5dfb4c1d';
 assert(!trade.flows.some(f=>f.chain==='bnb'&&f.block>bnbEnd));
 assert(bnb.recentCursor>=bnbEnd&&bnb.cursor>=bnbEnd);
 Object.assign(bnb,{cursor:bnbEnd,cursorHash:bnbHash,recentCursor:bnbEnd,recentHash:bnbHash});
 for(const state of Object.values(trade.chains))delete state.nonces;
 trade.walletReadings=(trade.walletReadings||[]).filter(r=>r.owner!==FORMER_VAULT);
 trade.historyComplete=false;trade.errors={base:'Verifying replacement Vault activity'};
 validateUniTradeBook(trade,UNI_CHAINS,ACTIVE_WALLETS);
 // Old opening inventory was zero. The cash reader checks this again for
 // the new wallet by reversing every token movement from its pinned balances.
 const state=cash.chains.base;
 assert.deepEqual(Object.keys(cash.chains),['base']);
 assert(Object.values(state.opening[FORMER_VAULT]).every(q=>q==='0'));
 state.opening[VAULT_WALLET]=state.opening[FORMER_VAULT];delete state.opening[FORMER_VAULT];
 cash.events=cash.events.filter(e=>e.block<=end);
 // The last verified old-wallet read proved every NFT was empty. Keep
 // those receipts so a later burn or reuse cannot affect the new Vault.
 assert(cash.complete&&state.cursor===state.head&&state.head>=VAULT_RECEIPTS.at(-1).block);
 assert(Object.values(cash.positions).every(p=>p.owner===FORMER_VAULT));
 cash.retiredVault={block:state.head,hash:state.hash,owed:cash.owed};
 state.cursor=end;state.hash=close.blockHash;state.balances=null;
 cash.owed={};cash.complete=false;cash.errors={base:'Rechecking Vault transfers and subsequent activity'};
 delete cash.lastVerified;
 validateUniStrategy(cash);
 // Replay the verified handover as a test only. Never publish simulated
 // balances, advance over unread new-wallet activity, or stamp it live.
 const check=structuredClone(cash),base=check.chains.base;
 check.events.push(...receipts);
 base.head=base.cursor=receipts.at(-1).block;base.hash=receipts.at(-1).blockHash;
 base.balances=structuredClone(strategySource.chains.base.balances);
 delete base.balances[FORMER_VAULT];
 base.balances[VAULT_WALLET]={...base.opening[VAULT_WALLET]};
 for(const r of VAULT_RECEIPTS)base.balances[VAULT_WALLET][r.token]=r.raw;
 const replay=replayUniStrategy(check);
 assert(!replay.funding.some(f=>f.block>end)&&!replay.settlements.some(f=>f.block>end));
 assert(!replay.positions.some(p=>p.liquidity!=='0'));
 assert(Math.abs(replay.capitalUsd-1598.489251)<1e-8);
 return {lp,cash,trade};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const files=['lpbook','uni-strategy','uni-trades'].map(name=>new URL('../'+name+'.json',import.meta.url));
 const {lp,cash,trade}=prepareVault(...files.map(file=>JSON.parse(readFileSync(file,'utf8'))));
 for(const [i,book] of [lp,cash,trade].entries())writeFileSync(files[i],JSON.stringify(book,null,i?2:1)+'\n');
 console.log('Verified two Base transfers and retained the original capital and all closed positions.');
}
