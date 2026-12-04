/* Wrangler uses this adapter for the two read-only deployment snapshots. */
import pools from '../../uni-pools.json' with { type: 'json' };
import trades from '../../uni-trades.json' with { type: 'json' };

const snapshots = new Map([
  ['uni-pools.json', JSON.stringify(pools)],
  ['uni-trades.json', JSON.stringify(trades)],
]);

export async function readFile(path, encoding) {
  const name = new URL(path).pathname.split('/').pop();
  if (!snapshots.has(name) || encoding !== 'utf8') {
    throw Object.assign(new Error('The bundled snapshot is unavailable.'), { code: 'ENOENT' });
  }
  return snapshots.get(name);
}
