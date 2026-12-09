/**
 * Debug sweep — ROADMAP "coverage gaps" + plan §B5 gates that need a
 * normal rate budget:
 *   · malformed hwid →400 INVALID_FORMAT
 *   · suspended / revoked key →400 LICENSE_* · invalid status →400
 *   · refresh: expired row →401 · logout revokes the cookie →401
 *   · crash-recovery: truncated backup bundle → restore400, server survives
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-edge-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'edge.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500';
process.env.RATE_LIMIT_VALIDATE = '100000';

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');

let srv, base, config, central, token, key, keyId, slug = 'edge-app';
let db;

async function post(url, body, headers = {}) {
  const res = await fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data, headers: res.headers, raw: res };
}
const cookieOf = (res) => {
  const c = res.headers.getSetCookie?.().find((x) => x.startsWith('ff_rt='))
    || [res.headers.get('set-cookie')].filter(Boolean).find((x) => x.startsWith('ff_rt='));
  return c ? c.split(';')[0] : null;
};

before(async () => {
  config = loadConfig({ withIdentity: true });
  central = await createApp(config);
  srv = central.app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  base = `http://127.0.0.1:${srv.address().port}`;
  db = central.db;

  const boot = await post('/api/auth/bootstrap', { username: 'admin', password: 'Edge-Pass-9021!' });
  token = boot.data.token;
  assert.ok(token, 'bootstrap token');
  const app = await post('/api/apps', { name: 'Edge App', prefix: 'EDG' }, { Authorization: `Bearer ${token}` });
  slug = app.data.slug;
  const gen = await post('/api/keys/generate', { slug, expiry: 'lifetime', count: 1 }, { Authorization: `Bearer ${token}` });
  key = gen.data.created[0].key;
  keyId = gen.data.created[0].id;
});

after(async () => {
  srv?.close();
  for (const k of ['DATA_DIR', 'DB_PATH']) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('validation edges (normal budget)', () => {
  test('malformed hwid →400 INVALID_FORMAT (never500)', async () => {
    for (const bad of ['nope', 'g'.repeat(64), 'A'.repeat(63), '', 'a'.repeat(65)]) {
      const r = await post('/api/v1/validate', { slug, key, hwid: bad });
      assert.equal(r.status, 400, `hwid ${JSON.stringify(bad)} →400, got ${r.status}: ${JSON.stringify(r.data)}`);
      assert.equal(r.data.error, 'INVALID_FORMAT');
    }
  });

  test('suspended key →400 LICENSE_SUSPENDED; revoked → LICENSE_REVOKED', async () => {
    const hwid = 'e'.repeat(64);
    const ok = await post('/api/v1/validate', { slug, key, hwid });
    assert.equal(ok.status, 200, 'control: active key validates');

    const susp = await post(`/api/keys/${keyId}/status`, { status: 'suspended' }, { Authorization: `Bearer ${token}` });
    assert.equal(susp.status, 200, JSON.stringify(susp.data));
    const r1 = await post('/api/v1/validate', { slug, key, hwid });
    assert.equal(r1.status, 400, `suspended rejected, got ${r1.status}`);
    assert.equal(r1.data.error, 'LICENSE_SUSPENDED');

    const rev = await post(`/api/keys/${keyId}/status`, { status: 'revoked' }, { Authorization: `Bearer ${token}` });
    assert.equal(rev.status, 200);
    const r2 = await post('/api/v1/validate', { slug, key, hwid });
    assert.equal(r2.status, 400, `revoked rejected, got ${r2.status}`);
    assert.equal(r2.data.error, 'LICENSE_REVOKED');
  });

  test('invalid status transition →400 INVALID_FORMAT', async () => {
    const r = await post(`/api/keys/${keyId}/status`, { status: 'exploded' }, { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, 'INVALID_FORMAT');
  });

  test('missing key id →404 NOT_FOUND (no phantom success)', async () => {
    const r = await post('/api/keys/999999999/status', { status: 'active' }, { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 404);
  });
});

describe('auth refresh edges', () => {
  async function login() {
    const r = await post('/api/auth/login', { username: 'admin', password: 'Edge-Pass-9021!' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return cookieOf(r);
  }

  test('expired refresh row →401 (TTL enforced at the DB row)', async () => {
    const c = await login();
    assert.ok(c, 'login issues ff_rt');
    const hash = (await import('node:crypto')).createHash('sha256').update(c.split('=')[1]).digest('hex');
    const before = db.prepare('SELECT expires_at FROM refresh_tokens WHERE id_hash = ?').get(hash);
    assert.ok(before, 'refresh row exists');
    db.prepare('UPDATE refresh_tokens SET expires_at = ? WHERE id_hash = ?').run(Date.now() - 1000, hash);
    const r = await post('/api/auth/refresh', null, { Cookie: c });
    assert.equal(r.status, 401, `expired refresh must401, got ${r.status}`);
    // restore a live row for any later use
    db.prepare('UPDATE refresh_tokens SET expires_at = ? WHERE id_hash = ?').run(Date.now() + 60_000, hash);
  });

  test('logout revokes the cookie → subsequent refresh401', async () => {
    const c = await login();
    assert.ok(c);
    const out = await post('/api/auth/logout', undefined, { Cookie: c });
    assert.equal(out.status, 200, 'logout succeeds');
    const r = await post('/api/auth/refresh', null, { Cookie: c });
    assert.equal(r.status, 401, 'revoked cookie must not refresh');
  });

  test('no cookie →401 (not a500)', async () => {
    const r = await post('/api/auth/refresh', null, {});
    assert.equal(r.status, 401);
  });
});

describe('crash-recovery (truncated bundle)', () => {
  test('truncated gzip in restore bundle →400, server keeps serving', async () => {
    const res = await fetch(`${base}/api/backup`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    const bundle = await res.json();

    // corrupt the db component mid-stream (simulates a truncated upload)
    const b64 = bundle.files.db.b64;
    bundle.files.db.b64 = b64.slice(0, Math.floor(b64.length / 2)) + b64.slice(-8);

    const r = await post('/api/restore', bundle, { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 400, `truncated bundle must400, got ${r.status}: ${JSON.stringify(r.data)}`);
    assert.ok(r.data.error, 'explicit error code, not a crash');

    // the server must still be alive and healthy after the failed restore
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200, 'server survives a failed restore');
    const me = await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(me.status, 200, 'JWT still valid after failed restore');
  });
});
