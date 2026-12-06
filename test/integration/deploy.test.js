/**
 * Deploy contract — Render Blueprint (pulled forward from Phase 6 ops
 * because the deploy must work on the FIRST click).
 *
 * Why this exists: Render builds with `npm install --omit=dev`. The
 * protection engines (lua→fengari, js→esbuild/obfuscator/bytenode) are
 * loaded at RUNTIME by the build worker — if they live in devDependencies
 * every server-side build fails in production while local tests (full
 * install) stay green. render.yaml is also a contract: one wrong/missing
 * field and the Blueprint silently deploys a broken or unsafe service.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';

const BUILTINS = new Set(builtinModules);

const root = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const yaml = fs.readFileSync(path.join(root, 'render.yaml'), 'utf8');

/** Bare specifiers statically imported by server code + engines + core. */
function runtimeImports(dir, out = new Set()) {
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) { walk(p); continue; }
      if (!/\.(js|mjs|cjs)$/.test(ent.name)) continue;
      const src = fs.readFileSync(p, 'utf8');
      for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"./][^'"]*)['"]/g)) {
        const spec = m[1];
        if (spec.startsWith('node:') || spec.startsWith('bun:')) continue;
        const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
        if (BUILTINS.has(name)) continue;
        out.add(name);
      }
    }
  };
  walk(dir);
  return out;
}

describe('Render deploy contract', () => {
  test('every runtime import is a production dependency (npm --omit=dev)', () => {
    const specs = new Set([
      ...runtimeImports(path.join(root, 'server/src')),
      ...runtimeImports(path.join(root, 'packages/engines')),
      ...runtimeImports(path.join(root, 'packages/core')),
    ]);
    const notInProd = [...specs].filter((s) => !pkg.dependencies?.[s]);
    assert.deepEqual(notInProd, [],
      'these runtime imports are NOT in package.json dependencies — Render ' +
      `installs with --omit=dev, so server-side builds would fail: ${notInProd.join(', ')}`);
  });

  test('engine packages are locked as production (not dev-only)', () => {
    for (const dep of ['fengari', 'esbuild', 'javascript-obfuscator', 'bytenode']) {
      const entry = lock.packages?.[`node_modules/${dep}`];
      assert.ok(entry, `lockfile contains ${dep}`);
      assert.notEqual(entry.dev, true, `${dep} must not be dev-only in the lock`);
    }
  });

  test('render.yaml: free Blueprint that boots safe on first click', () => {
    assert.match(yaml, /plan:\s*free/, 'stays on the 0đ plan');
    assert.match(yaml, /healthCheckPath:\s*\/api\/health/, 'health route exists in app');
    assert.match(yaml, /startCommand:\s*npm start/, 'package.json start script');
    assert.match(yaml, /buildCommand:.*npm ci/, 'reproducible install from lockfile');
    assert.match(yaml, /--omit=dev/, 'no devDependencies on Render');
    assert.match(yaml, /NODE_ENV\s*\n\s*value:\s*production/, 'production mode');
    assert.match(yaml, /HOST\s*\n\s*value:\s*0\.0\.0\.0/, 'bind all interfaces (Render health)');
    assert.match(yaml, /TRUST_PROXY/, 'proxy awareness (per-IP keys + HSTS)');
    assert.match(yaml, /region:\s*singapore/, 'lowest latency for VN clients');
    assert.match(yaml, /PUBLIC_BASE/, 'absolute URLs for artifacts/apiBase');
    // disk: paid-upgrade path documented, mount matches DATA_DIR on native runtime
    assert.match(yaml, /disk:/, 'paid-upgrade disk block present (commented for free tier)');
    assert.match(yaml, /opt\/render\/project\/src\/data/, 'disk path matches DATA_DIR on native runtime');
  });

  test('node runtime pinned and consistent with engines', () => {
    const nvmrc = fs.readFileSync(path.join(root, '.nvmrc'), 'utf8').trim();
    assert.match(nvmrc, /^2[0-9]/, `.nvmrc pins a Node 2x (got ${nvmrc})`);
    assert.ok(pkg.engines.node.includes('>=22'), 'engines floor matches');
  });

  test('lockfile in sync with package.json dependencies', () => {
    const rootEntry = lock.packages?.[''] || {};
    for (const [name, ver] of Object.entries(pkg.dependencies || {})) {
      assert.ok(lock.packages?.[`node_modules/${name}`], `${name} present in lock`);
      assert.equal(rootEntry.dependencies?.[name], ver, `lock root lists ${name}@${ver}`);
      assert.notEqual(lock.packages[`node_modules/${name}`].dev, true, `${name} must not be dev-only`);
    }
  });
});
