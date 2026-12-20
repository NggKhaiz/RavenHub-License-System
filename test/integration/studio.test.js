/**
 * Local Studio tests — loopback-only obfuscation workbench.
 * Asserts the security model: binds127.0.0.1, strict CSP, no-store,
 * cross-origin refusal, size cap, and correct obfuscation output.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { createStudio } from '../../studio/server.js';
import { runLua } from '../../packages/engines/lua/src/runner.js';

let studio;
let base;

before(async () => {
  studio = await createStudio({ port: 0 }); // ephemeral port for tests
  base = `http://127.0.0.1:${studio.port}`;
});

after(async () => {
  await studio.close();
});

describe('studio server', () => {
  test('binds loopback exclusively', () => {
    const addr = studio.server.address();
    assert.equal(addr.address, '127.0.0.1', 'must bind127.0.0.1 only');
  });

  test('GET / serves UI with strict security headers', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /FoxForge Local Studio/);
    assert.match(html, /SOURCE NEVER LEAVES/);
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'self'/);
    assert.ok(!csp.includes('unsafe-inline'), 'no unsafe-inline in CSP');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  });

  test('serves app.js + style.css (no inline scripts)', async () => {
    const js = await fetch(`${base}/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-security-policy') || '', /script-src 'self'/);
    const css = await fetch(`${base}/style.css`);
    assert.equal(css.status, 200);
    const html = await (await fetch(`${base}/`)).text();
    assert.ok(!/<script(?![^>]*src=)/i.test(html), 'no inline <script> tags');
    assert.ok(!/<style[\s>]/i.test(html), 'no inline <style> blocks (CSP)');
  });

  test('health endpoint', async () => {
    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.local, true);
  });

  test('POST /api/protect obfuscates and output still runs', async () => {
    const source = `
      local function greet(n)
        local msg = 'hello ' .. n
        return msg
      end
      local a = 1
      local b = a + 2
      local c = b * 3
      local d = c - 1
      print(greet('fox'), a, b, c, d)
    `;
    const res = await fetch(`${base}/api/protect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, profile: 'standard', seed: '4242' }),
    });
    assert.equal(res.status, 200);
    const { code, stats } = await res.json();
    assert.ok(code.length > source.length, 'protected output expected');
    assert.ok(stats.strings >= 1);
    assert.ok(stats.junk >= 1, 'junk active in standard');
    assert.ok(stats.cff >= 1, 'CFF active in standard');
    const r = runLua(code);
    assert.ok(r.ok, r.error);
    assert.match(r.output, /hello fox/);
    // no-store on API responses too
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  test('profile validation + seed parsing', async () => {
    const mk = (body) => fetch(`${base}/api/protect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    // invalid profile → falls back to standard (validated enum)
    let res = await mk({ source: 'print(1)', profile: 'evil' });
    assert.equal(res.status, 200);
    let j = await res.json();
    assert.equal(j.stats.profile, 'standard');
    // bad seed
    res = await mk({ source: 'print(1)', seed: 'not-a-number' });
    assert.equal(res.status, 400);
    // missing source
    res = await mk({});
    assert.equal(res.status, 400);
    // invalid JSON
    res = await fetch(`${base}/api/protect`, { method: 'POST', body: '{nope' });
    assert.equal(res.status, 400);
  });

  test('size cap (1 MB) enforced', async () => {
    const big = 'x'.repeat(1024 * 1024 + 10);
    const res = await fetch(`${base}/api/protect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: big }),
    });
    assert.equal(res.status, 413);
  });

  test('cross-origin browser requests refused', async () => {
    const res = await fetch(`${base}/api/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(res.status, 403);
    const res2 = await fetch(`${base}/`, { headers: { Origin: 'http://localhost:' + studio.port } });
    assert.equal(res2.status, 200, 'local origin allowed');
  });

  test('unknown routes → 404, wrong method → 404', async () => {
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    assert.equal((await fetch(`${base}/api/protect`, { method: 'GET' })).status, 404);
  });
});

describe('single-file bundle (one-file auto-run hosts)', () => {
  let bundled;
  let bbase;

  before(async () => {
    const { execFileSync } = await import('node:child_process');
    const path = await import('node:path');
    const root = path.resolve(import.meta.dirname, '../..');
    execFileSync(process.execPath, ['scripts/bundle-studio.mjs'], { cwd: root, stdio: 'pipe' });
    const mod = await import(path.join(root, 'dist/foxforge-studio.mjs'));
    bundled = await mod.createStudio({ port: 0 });
    bbase = `http://127.0.0.1:${bundled.port}`;
  });

  after(async () => {
    if (bundled) await bundled.close();
    const fs = await import('node:fs');
    const path = await import('node:path');
    fs.rmSync(path.resolve(import.meta.dirname, '../../dist/foxforge-studio.mjs'), { force: true });
  });

  test('bundle builds and serves UI from inlined assets', async () => {
    const res = await fetch(`${bbase}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /FoxForge Local Studio/);
    const css = await fetch(`${bbase}/style.css`);
    assert.equal(css.status, 200, 'style.css must be embedded');
    const js = await fetch(`${bbase}/app.js`);
    assert.equal(js.status, 200, 'app.js must be embedded');
  });

  test('bundle obfuscates correctly', async () => {
    const res = await fetch(`${bbase}/api/protect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: "print('single file ok')", profile: 'standard', seed: '9' }),
    });
    assert.equal(res.status, 200);
    const { code, stats } = await res.json();
    assert.ok(stats.strings >= 1);
    const { runLua } = await import('../../packages/engines/lua/src/runner.js');
    const r = runLua(code);
    assert.ok(r.ok, r.error);
    assert.match(r.output, /single file ok/);
  });
});
