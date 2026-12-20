/**
 * Bundle the Local Studio into ONE zero-dependency file.
 *
 *   node scripts/bundle-studio.mjs   →   dist/foxforge-studio.mjs
 *
 * The output runs on any host that can run `node <file>` (including free
 * "upload one file, it auto-runs" hosts): UI assets are inlined via
 * globalThis.__FF_STUDIO_ASSETS__, and the whole obfuscation engine
 * (parser/transforms/VM) has zero npm dependencies in this graph.
 *
 * Run it:  node dist/foxforge-studio.mjs    → http://127.0.0.1:7331
 */
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist', 'foxforge-studio.mjs');

const assets = {};
for (const f of ['index.html', 'app.js', 'style.css']) {
  assets[f] = fs.readFileSync(path.join(ROOT, 'studio', f), 'utf8');
}

await build({
  entryPoints: [path.join(ROOT, 'studio', 'server.js')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: OUT,
  legalComments: 'inline',
  banner: {
    js: `globalThis.__FF_STUDIO_ASSETS__ = ${JSON.stringify(assets)};`,
  },
  logLevel: 'info',
});

const size = fs.statSync(OUT).size;
process.stdout.write(`\nbundled → ${path.relative(ROOT, OUT)} (${(size / 1024).toFixed(1)} KB, zero deps)\n`);
