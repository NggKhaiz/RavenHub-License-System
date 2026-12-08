/**
 * P8.7 / H2 — keyless server policy integration:
 *   off (default) → 403 · fingerprint → HWID self-grant (signed, re-validatable)
 *   first-run → needs ONE normal key activation first · toggle fully audited.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

// isolated DB BEFORE config loads (mirror p6/dav harness)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-keyless-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'keyless.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500';
process.env.RATE_LIMIT_VALIDATE = '100000';

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');
const { deriveSignSecret } = await import('../../server/src/middleware/index.js');
const { signHeaders } = await import('../../packages/cli/src/sign.js');
const { verify, PURPOSES } = await import('../../packages/core/src/index.js');

const PASSWORD = 'FoxForge!2026#secure';
const HWID_A = 'a'.repeat(64);
const HWID_B = 'b'.repeat(64);

let srv, base, central, config, token;

async function sj(method, url, body) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const secret = deriveSignSecret(config.jwtSecret, token);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    ...signHeaders(secret, method, url, payload ?? ''),
  };
  const res = await fetch(base + url, { method, headers, body: payload });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

async function post(url, body) {
  const res = await fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

before(async () => {
  config = loadConfig({ withIdentity: true });
  central = await createApp(config);
  srv = central.app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  base = `http://127.0.0.1:${srv.address().port}`;

  const boot = await post('/api/auth/bootstrap', { username: 'admin', password: PASSWORD });
  token = boot.data?.token;
  assert.ok(token, 'bootstrap token: ' + JSON.stringify(boot));
});

after(async () => {
  srv?.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe('keyless policy (H2)', () => {
  let slug = 'klapp';

  test('setup: create app + one normal key', async () => {
    const a = await sj('POST', '/api/apps', { name: 'Keyless App', slug });
    assert.equal(a.status, 200, JSON.stringify(a.data));
    const k = await sj('POST', '/api/keys/generate', { slug, expiry: 'monthly', maxDevices: 1, count: 1 });
    assert.equal(k.status, 200, JSON.stringify(k.data));
    assert.ok(k.data.created?.[0]?.key, 'issued key');
  });

  test('default policy = off → POST /api/v1/keyless → 403 FORBIDDEN', async () => {
    const r = await post('/api/v1/keyless', { slug, hwid: HWID_A });
    assert.equal(r.status, 403, JSON.stringify(r.data));
    assert.equal(r.data.error, 'FORBIDDEN');
  });

  test('toggle policy → fingerprint (audited)', async () => {
    const r = await sj('POST', `/api/apps/${slug}/keyless`, { mode: 'fingerprint' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.keyless, 'fingerprint');
    const au = await sj('GET', '/api/audit?limit=20');
    const ev = (au.data.entries || []).find((x) => x.action === 'app.keyless');
    assert.ok(ev, 'app.keyless audit row');
  });

  test('invalid mode → 400', async () => {
    const r = await sj('POST', `/api/apps/${slug}/keyless`, { mode: 'unlimited' });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.equal(r.data.error, 'INVALID_FORMAT');
  });

  test('fingerprint: device self-grant is signed and verifies offline', async () => {
    const r = await post('/api/v1/keyless', { slug, hwid: HWID_A });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.valid, true);
    assert.ok(r.data.signature && r.data.pub, 'grant is signed');
    // offline verify — same call a client/SDK performs
    const ok = verify(r.data.pub, PURPOSES.LICENSE_RES, r.data.payload, r.data.signature);
    assert.equal(ok, true, 'signature verifies');
    assert.equal(r.data.payload.app, slug);
    assert.equal(r.data.payload.hwid, null); // keyless grants carry no typed key binding in payload
    assert.ok(r.data.payload.key.startsWith('FOX') || r.data.payload.key.includes('-'), 'grant key present');
  });

  test('fingerprint: second device also self-grants; same device re-grants', async () => {
    const a = await post('/api/v1/keyless', { slug, hwid: HWID_A });
    assert.equal(a.status, 200);
    assert.equal(a.data.valid, true);
    const b = await post('/api/v1/keyless', { slug, hwid: HWID_B });
    assert.equal(b.status, 200, JSON.stringify(b.data));
    assert.equal(b.data.valid, true);
    assert.notEqual(a.data.payload.key, b.data.payload.key, 'per-device keys');
  });

  test('grant key re-validates through /v1/validate (precheck passes)', async () => {
    const g = await post('/api/v1/keyless', { slug, hwid: HWID_A });
    assert.equal(g.status, 200);
    const v = await post('/api/v1/validate', { slug, key: g.data.payload.key, hwid: HWID_A });
    assert.equal(v.status, 200, JSON.stringify(v.data));
    assert.equal(v.data.valid, true);
    assert.ok(verify(v.data.pub, PURPOSES.LICENSE_RES, v.data.payload, v.data.signature));
  });

  test('first-run: unknown device blocked until one key activation', async () => {
    await sj('POST', `/api/apps/${slug}/keyless`, { mode: 'first-run' });
    const blocked = await post('/api/v1/keyless', { slug, hwid: 'c'.repeat(64) });
    assert.equal(blocked.status, 403, JSON.stringify(blocked.data));
    assert.equal(blocked.data.error, 'FORBIDDEN');

    // one normal key activation binds the device
    const list = await sj('GET', '/api/keys?app=' + slug);
    const key = (list.data.keys || []).find((x) => !String(x.key).includes('keyless') && x.note !== 'keyless:fingerprint')?.key
      || (list.data.keys || [])[0]?.key;
    assert.ok(key, 'existing key: ' + JSON.stringify(list.data));
    const bind = await post('/api/v1/validate', { slug, key, hwid: 'c'.repeat(64) });
    assert.equal(bind.status, 200, JSON.stringify(bind.data));
    assert.equal(bind.data.valid, true);

    // now keyless works for that device
    const grant = await post('/api/v1/keyless', { slug, hwid: 'c'.repeat(64) });
    assert.equal(grant.status, 200, JSON.stringify(grant.data));
    assert.equal(grant.data.valid, true);
    assert.equal(verify(grant.data.pub, PURPOSES.LICENSE_RES, grant.data.payload, grant.data.signature), true);
  });

  test('unknown app → 400/404 fail-closed', async () => {
    await sj('POST', `/api/apps/${slug}/keyless`, { mode: 'fingerprint' });
    const r = await post('/api/v1/keyless', { slug: 'no-such-app', hwid: HWID_A });
    assert.ok(r.status === 400 || r.status === 404, `got ${r.status}`);
  });
});
