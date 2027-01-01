/* Only the internal data service needs snapshots. Never upload a browsing UI during the pause. */
import { readFile, mkdir, realpath, stat, copyFile, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve, relative, sep } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = ['data.json', 'history.json', 'claims.json', 'positions.json', 'lpbook.json',
  'morpho-history.json', 'strategy-ranges.json', 'kat-trades.json', 'vkat-votes.json',
  'avkat-events.json', 'katana-revenue.json', 'uni-pools.json', 'uni-bnb-logs.json', 'uni-base-logs.json', 'uni-pool-history.json', 'uni-trades.json', 'uni-strategy.json'];
export async function buildCloudflare({ root = ROOT, output = resolve(root, 'cloudflare/web/public') } = {}) {
  root = await realpath(root);
  output = resolve(output);
  const staged = new Map();
  for (const name of DATA) {
    const source = await realpath(resolve(root, name));
    if (source !== resolve(root, name) || !(await stat(source)).isFile()) {
      throw Error('Unexpected snapshot source: ' + name);
    }
    staged.set(name, source);
  }
  if (output === root || !relative(root, output).split(sep).join('/').startsWith('cloudflare/web/')) throw Error('Choose a generated Cloudflare web directory.');
  await rm(output, { recursive: true, force: true });
  for (const [name, source] of staged) {
    const target = resolve(output, name);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
  }
  return { output, files: staged.size };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result = await buildCloudflare();
  console.log('Internal dashboard snapshots ready: ' + result.files + ' files.');
}
