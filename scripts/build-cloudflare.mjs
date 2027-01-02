/* Stage only the private service's inputs. The dashboard runs locally. */
import { readFile, mkdir, realpath, stat, copyFile, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve, relative, sep } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const snapshots = ['data.json', 'history.json', 'claims.json', 'positions.json', 'lpbook.json',
  'morpho-history.json', 'strategy-ranges.json', 'kat-trades.json', 'vkat-votes.json',
  'avkat-events.json', 'katana-revenue.json', 'uni-pools.json', 'uni-bnb-logs.json', 'uni-base-logs.json', 'uni-pool-history.json', 'uni-trades.json', 'uni-strategy.json'];
// Wrangler can restore a workers.dev route on deploy if the flag is omitted.
// Fail the build before changing any assets if public access could return.
async function checkDeployment(root) {
  for (const [file, main] of [
    ['wrangler.jsonc', 'runtime.mjs'],
    ['web/wrangler.jsonc', 'runtime.mjs'],
    ['web/wrangler.tigerfoundation.jsonc', 'paused.mjs'],
  ]) {
    const config = JSON.parse(await readFile(resolve(root, 'cloudflare', file), 'utf8'));
    if (config.workers_dev !== false || config.preview_urls !== false ||
        config.route || config.routes?.length || config.main !== main ||
        (file.startsWith('web/') && config.assets?.run_worker_first !== true)) {
      throw Error('Public dashboard access must stay disabled in cloudflare/' + file);
    }
  }
}

export async function buildCloudflare({ root = ROOT, output = resolve(root, 'cloudflare/web/public') } = {}) {
  root = await realpath(root);
  await checkDeployment(root);
  output = resolve(output);
  const staged = new Map();
  for (const name of snapshots) {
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
