/* Stage the public application only. Collectors and private configuration stay in the checkout. */
import { readFile, mkdir, realpath, stat, writeFile, copyFile, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve, relative, extname, sep } from 'node:path';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = ['data.json', 'history.json', 'claims.json', 'positions.json', 'lpbook.json',
  'morpho-history.json', 'strategy-ranges.json', 'kat-trades.json', 'vkat-votes.json',
  'avkat-events.json', 'katana-revenue.json', 'uni-pools.json', 'uni-bnb-logs.json', 'uni-base-logs.json', 'uni-pool-history.json', 'uni-trades.json', 'uni-strategy.json'];
const EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css', '.webmanifest', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico']);

export async function buildCloudflare({ root = ROOT, output = resolve(root, 'cloudflare/web/public') } = {}) {
  root = await realpath(root);
  output = resolve(output);
  const sandbox = { self: { addEventListener() {} } };
  vm.runInNewContext(await readFile(resolve(root, 'sw.js'), 'utf8'), sandbox, { timeout: 1000 });
  const queue = [...sandbox.SHELL_ASSETS, ...DATA.map(name => '/' + name), '/sw.js',
    '/dashboard.html', '/dashboard.js', '/portfolio-core.mjs', '/base-config.mjs'];
  const staged = new Map();
  while (queue.length) {
    const url = new URL(queue.shift(), 'https://assets.invalid/');
    if (url.origin !== 'https://assets.invalid') continue;
    const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).slice(1);
    if (staged.has(name)) continue;
    if (name.split('/').some(part => part.startsWith('.') || part === 'api' || part === 'cloudflare')
      || !EXTENSIONS.has(extname(name)) && !DATA.includes(name)) throw Error('Non-public asset in application graph: ' + name);
    const source = await realpath(resolve(root, name));
    if (relative(root, source).startsWith('..') || source !== resolve(root, name)) throw Error('Public asset leaves the project: ' + name);
    if (!(await stat(source)).isFile()) throw Error('Public asset is not a file: ' + name);
    staged.set(name, source);
    if (!['.html', '.js', '.mjs', '.css', '.webmanifest'].includes(extname(name))) continue;
    const text = await readFile(source, 'utf8');
    for (const match of text.matchAll(/["'(]((?:\.\.?\/|\/)[^\s"'()<>]+)["')]/g)) {
      const dependency = new URL(match[1], url);
      if (dependency.pathname.startsWith('/api/')) continue;
      if (EXTENSIONS.has(extname(dependency.pathname)) || DATA.includes(dependency.pathname.slice(1))) queue.push(dependency.href);
    }
  }
  if (output === root || !relative(root, output).split(sep).join('/').startsWith('cloudflare/web/')) throw Error('Choose a generated Cloudflare web directory.');
  await rm(output, { recursive: true, force: true });
  for (const [name, source] of staged) {
    const target = resolve(output, name);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
  }
  await writeFile(resolve(output, '_headers'), '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n\n/*.html\n  Cache-Control: no-cache\n\n/*.json\n  Cache-Control: no-cache\n\n/sw.js\n  Cache-Control: no-cache\n  Service-Worker-Allowed: /\n');
  await writeFile(resolve(output, '_redirects'), '/ /index.html 200\n');
  return { output, files: staged.size };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result = await buildCloudflare();
  console.log('Cloudflare public assets ready: ' + result.files + ' files.');
}
