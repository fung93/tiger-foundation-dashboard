// One active wallet pair across Portfolio, the agent, LP Book and UNI Hub.
// The former Vault remains a historical owner, never a third live balance.
export const MAIN_WALLET='0xb378207ab46aa2105eb1cb94ae8a5bab57316de1';
export const VAULT_WALLET='0x077ab60f6fe42800fc637de3ee9a2358a80e6888';
export const FORMER_VAULT='0x4da1d0d5f7b123364d7580f19b716de2ed4e9770';
export const ACTIVE_WALLETS=Object.freeze([MAIN_WALLET,VAULT_WALLET]);
export const PRIOR_WALLETS=Object.freeze([MAIN_WALLET,FORMER_VAULT]);
export const VAULT_CHANGE='tiger-vault-2026-12-31';
// Last old-wallet close on Base and last verified BNB checkpoint before the move.
export const OLD_THROUGH=Object.freeze({base:77435979,bnb:142459161});
export const VAULT_RECEIPTS=Object.freeze([
  {block:77437574,hash:'0xad9cfd47e2b8dc8e238360d45192ee23fae09c17afebafc09da9f60d672b3ea1',
    blockHash:'0xdd6262306c4e750b9a7e1cd4a2145ac421054f164138884719637cf317595bf5',
    token:'0xc3de830ea07524a0761646a6a4e4be0e114a3c83',raw:'2741355984846124909'},
  {block:77449988,hash:'0x51c9e5fecb3216707483b937211b7e04dc706ae980909cc963a088b95f09f652',
    blockHash:'0x8965affbf4917d0989d3fd38e5a14730e6c1f7317c969cd0975238cacc77b6d0',
    token:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',raw:'1600544894'},
]);
export function migratedVault(book){
  if(book.vaultChange===undefined)return false;
  if(book.vaultChange!==VAULT_CHANGE||book.wallets?.length!==2||ACTIVE_WALLETS.some((a,i)=>a!==book.wallets[i]))
    throw Error('Unexpected Vault migration registry');
  return true;
}
export function historicalOwner(book,chain,block,owner){
  return migratedVault(book)&&Number.isSafeInteger(block)&&block<=OLD_THROUGH[chain]&&owner===FORMER_VAULT;
}
// Never identify transfers by shortened addresses, symbol, time or amount alone.
export function vaultReceipt(e){
  if(e?.chain!=='base'||e.moves?.length!==1||e.trade||e.lp?.length)return false;
  const m=e.moves[0];
  return m.from===FORMER_VAULT&&m.to===VAULT_WALLET&&VAULT_RECEIPTS.some(r=>
    e.hash===r.hash&&e.block===r.block&&e.blockHash===r.blockHash&&m.token===r.token&&String(m.raw)===r.raw);
}
