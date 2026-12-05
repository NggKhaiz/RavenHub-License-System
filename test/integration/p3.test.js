/**
 * P3 tests — SDK cache security + engine protect pipeline E2E
 * (builds a real protected binary bundle and executes it).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

/** run loader in a child process WITHOUT blocking our event loop (server lives here) */
function runLoader(loaderPath, env, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [loaderPath], { cwd: path.dirname(loaderPath), env: { ...process.env, ...env } });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}
import { once } from 'node:events';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p3-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500';
process.env.RATE_LIMIT_VALIDATE = '100000';

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');
const { saveCache, loadCache, wipe } = await import('../../packages/sdk-node/src/cache.js');
const { validateLicense, deviceHwid } = await import('../../packages/sdk-node/src/index.js');
const { protect } = await import('../../packages/engines/node/src/index.js');
const { verify } = await import('../../packages/core/src/ecdsa.js');

let srv, base, token, config, db;
const PASSWORD = 'FoxForge!2026#secure';

async function j(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

before(async () => {
  config = loadConfig({ withIdentity: true });
  const ctx = await createApp(config);
  db = ctx.db;
  srv = ctx.app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  base = `http://127.0.0.1:${srv.address().port}`;
  await j('POST', '/api/auth/bootstrap', { username: 'admin', password: PASSWORD });
  token = (await j('POST', '/api/auth/login', { username: 'admin', password: PASSWORD })).data.token;
  await j('POST', '/api/apps', { name: 'P3 Demo', slug: 'p3demo', prefix: 'P3' });
  await j('POST', '/api/keys/generate', { slug: 'p3demo', expiry: 'daily', maxDevices: 1 });
});

after(() => {
  srv?.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ok */ }
});

describe('SDK cache security', () => {
  const hwid = 'ab'.repeat(32);
  const payload = { nonce: 'n'.repeat(32), key: 'P3-1', app: 'p3demo', exp: Date.now() + 3600_000 };

  test('roundtrip save/load', () => {
    const p = path.join(tmp, 'cache1');
    saveCache(p, { payload, hwid, slug: 'p3demo' });
    const got = loadCache(p, { hwid, slug: 'p3demo' });
    assert.deepEqual(got, payload);
  });

  test('different hwid → rejected + wiped', () => {
    const p = path.join(tmp, 'cache2');
    saveCache(p, { payload, hwid, slug: 'p3demo' });
    const got = loadCache(p, { hwid: 'cd'.repeat(32), slug: 'p3demo' });
    assert.equal(got, null);
    assert.equal(fs.existsSync(p), false);
  });

  test('clock rollback (system clock behind cache creation) → wiped', () => {
    const p = path.join(tmp, 'cache3');
    saveCache(p, { payload, hwid, slug: 'p3demo' });
    // real attack: user sets clock BACK before the cache was created
    // → now < createdAt (createdAt is sealed inside AEAD, cannot be edited)
    const got = loadCache(p, { hwid, slug: 'p3demo', now: Date.now() - 60_000 });
    assert.equal(got, null);
    assert.equal(fs.existsSync(p), false);
  });

  test('tampered cache byte → rejected', () => {
    const p = path.join(tmp, 'cache4');
    saveCache(p, { payload, hwid, slug: 'p3demo' });
    const raw = fs.readFileSync(p, 'utf8');
    const blob = JSON.parse(raw);
    blob.ct = blob.ct.slice(0, -4) + 'AAAA';
    fs.writeFileSync(p, JSON.stringify(blob));
    assert.equal(loadCache(p, { hwid, slug: 'p3demo' }), null);
  });

  test('slug swap → rejected (AAD binds slug)', () => {
    const p = path.join(tmp, 'cache5');
    saveCache(p, { payload, hwid, slug: 'p3demo' });
    assert.equal(loadCache(p, { hwid, slug: 'other-app' }), null);
  });

  test('deviceHwid deterministic + 64hex', () => {
    const salt = Buffer.alloc(32, 7);
    const a = deviceHwid(salt);
    const b = deviceHwid(salt);
    assert.equal(a, b);
    assert.match(a, /^[0-9a-f]{64}$/);
  });
});

describe('SDK validateLicense against live server', () => {
  let bundleConfig, validKey;

  before(async () => {
    bundleConfig = (await j('GET', '/api/apps/p3demo/bundle-config')).data;
    assert.equal(bundleConfig.slug, 'p3demo');
    assert.match(bundleConfig.checkSalt, /^[0-9a-f]{64}$/);
    validKey = (await j('POST', '/api/keys/generate', { slug: 'p3demo', expiry: 'daily', maxDevices: 1 })).data.created[0].key;
  });

  test('valid key → ok online, cache written', async () => {
    const workDir = path.join(tmp, 'work1');
    fs.mkdirSync(workDir);
    const cfg = { ...bundleConfig, apiBase: base };
    const res = await validateLicense(cfg, { key: validKey, workDir });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.payload.app, 'p3demo');
    assert.ok(fs.existsSync(path.join(workDir, '.foxforge-cache')));
  });

  test('second call hits offline cache', async () => {
    const workDir = path.join(tmp, 'work1'); // same dir → cache exists
    const res = await validateLicense({ ...bundleConfig, apiBase: 'http://127.0.0.1:1' }, { key: validKey, workDir });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.offline, true);
  });

  test('bad format key → rejected without network', async () => {
    const res = await validateLicense({ ...bundleConfig, apiBase: 'http://127.0.0.1:1' }, { key: 'nope', workDir: tmp });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'INVALID_FORMAT');
  });

  test('wrong-salt config → HMAC fail', async () => {
    const res = await validateLicense(
      { ...bundleConfig, apiBase: 'http://127.0.0.1:1', checkSalt: 'ff'.repeat(32) },
      { key: validKey, workDir: tmp }
    );
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'HMAC_CHECK_FAILED');
  });
});

describe('engine — protect pipeline E2E', () => {
  test('build protected app → loader runs, enforces license', async () => {
    // 1. tiny user app
    const userApp = path.join(tmp, 'userapp.js');
    fs.writeFileSync(userApp, `
      const secret = 'APP-OUTPUT-OK-' + (2 + 2);
      console.log(secret);
      module.exports = { secret };
    `);

    const bc = (await j('GET', '/api/apps/p3demo/bundle-config')).data;
    const cfg = { ...bc, apiBase: base };
    const outDir = path.join(tmp, 'dist');

    const report = await protect({ entry: userApp, out: outDir, profile: 'lite', licenseConfig: cfg });
    assert.ok(report.ms >= 0);
    // intermediates shredded
    assert.equal(fs.existsSync(path.join(outDir, '.work', 'bundle.js')), false);
    assert.equal(fs.existsSync(path.join(outDir, 'bundle.jsc')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'loader.js')), true);

    // 2. no key → exit 1, no app output
    const key = (await j('POST', '/api/keys/generate', { slug: 'p3demo', expiry: 'daily', maxDevices: 1 })).data.created[0].key;
    const noKey = await runLoader(path.join(outDir, 'loader.js'), { FOXFORGE_LICENSE_KEY: '' });
    assert.equal(noKey.status, 1, 'must exit 1 without key');
    assert.ok(!noKey.stdout.includes('APP-OUTPUT-OK'), 'no app output without license');

    // 3. valid key → app runs
    const okRun = await runLoader(path.join(outDir, 'loader.js'), { FOXFORGE_LICENSE_KEY: key });
    assert.equal(okRun.status, 0, `loader failed: ${okRun.stderr}`);
    assert.ok(okRun.stdout.includes('APP-OUTPUT-OK-4'), `got: ${okRun.stdout} / ${okRun.stderr}`);

    // 4. tampered jsc → integrity fail
    const jsc = path.join(outDir, 'bundle.jsc');
    const orig = fs.readFileSync(jsc);
    const tampered = Buffer.from(orig);
    // flip a byte deep inside (after header)
    tampered[Math.min(100, tampered.length - 1)] ^= 0xff;
    fs.writeFileSync(jsc, tampered);
    const tamperedRun = await runLoader(path.join(outDir, 'loader.js'), { FOXFORGE_LICENSE_KEY: key }, 20000);
    assert.equal(tamperedRun.status, 1, 'tampered jsc must be rejected');
    assert.ok(!tamperedRun.stdout.includes('APP-OUTPUT-OK'));
    fs.writeFileSync(jsc, orig); // restore for other tests
  });
});
