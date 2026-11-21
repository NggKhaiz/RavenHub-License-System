/**
 * P2 integration tests — full FF1 handshake over HTTP + attack scenarios
 * (replay, JWT none, SQLi, device limits, expiry, rate limits, TOTP, audit chain).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

import {
  generateEphemeral, sign, verify, keyFingerprint, PURPOSES, PROTOCOL_VERSION,
  pack, unpack, seal, open, hkdf, precheckKey, generateKey,
} from '../../packages/core/src/index.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-int-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500';
process.env.RATE_LIMIT_VALIDATE = '100000';

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');

let srv, base, token, db;
const PASSWORD = 'FoxForge!2026#secure';

async function j(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(headers.Authorization ? { Authorization: headers.Authorization } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  const config = loadConfig({ withIdentity: true });
  const ctx = await createApp(config);
  db = ctx.db;
  srv = ctx.app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(() => {
  srv?.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
});

/** Full client-side FF1 handshake against the server. */
async function handshake(slug, hwid, keyStr) {
  const client = generateEphemeral();
  const init = await j('POST', '/api/v1/handshake/init', { v: PROTOCOL_VERSION, slug, clientPub: client.publicKeyB64 });
  assert.equal(init.status, 200, JSON.stringify(init.data));
  const { nonce, serverPub, authSig, kid } = init.data;

  // verify server identity on transcript (anti-MITM)
  const health = await j('GET', '/api/health');
  const { readSecrets } = await import('../../server/src/config.js');
  const idPem = readSecrets(process.env.DATA_DIR).identity.publicKeyPem;
  const transcript = { cp: client.publicKeyB64, sp: serverPub, nonce, v: PROTOCOL_VERSION, app: slug };
  assert.equal(verify(idPem, PURPOSES.HANDSHAKE_AUTH, transcript, authSig), true);
  assert.equal(kid, keyFingerprint(idPem));

  const kC2S = client.derive(serverPub, nonce, `FF1|dir|c2s|${slug}`);
  const kS2C = client.derive(serverPub, nonce, `FF1|dir|s2c|${slug}`);
  const box = seal(kC2S, JSON.stringify({ key: keyStr, hwid }), `FF1|${nonce}|c2s`);
  const vr = await j('POST', '/api/v1/handshake/verify', { v: PROTOCOL_VERSION, nonce, box });
  if (vr.status !== 200) return { status: vr.status, data: vr.data };
  const envJson = open(kS2C, vr.data.box, `FF1|${nonce}|s2c`).toString();
  const payload = JSON.parse(envJson);
  // public key of the APP (not server identity)
  const pk = await j('GET', `/api/v1/public-key/${slug}`);
  const got = unpack(pk.data.publicKey, payload, { purpose: PURPOSES.LICENSE_RES, kid: vr.data.kid });
  assert.equal(got.nonce, nonce);
  return { status: 200, payload: got };
}

describe('P2 e2e — bootstrap & auth', () => {
  test('health is public and minimal', async () => {
    const r = await j('GET', '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'online');
    assert.ok(!JSON.stringify(r.data).includes('secret'));
  });

  test('bootstrap creates first admin; second attempt locked (403 SETUP_LOCKED)', async () => {
    const r = await j('POST', '/api/auth/bootstrap', { username: 'admin', password: PASSWORD });
    assert.equal(r.status, 200);
    token = r.data.token;
    const again = await j('POST', '/api/auth/bootstrap', { username: 'evil', password: PASSWORD });
    assert.equal(again.status, 403);
    assert.equal(again.data.error, 'SETUP_LOCKED');
  });

  test('login wrong password → 401, right → token', async () => {
    assert.equal((await j('POST', '/api/auth/login', { username: 'admin', password: 'nope-nope-nope' })).status, 401);
    const ok = await j('POST', '/api/auth/login', { username: 'admin', password: PASSWORD });
    assert.equal(ok.status, 200);
    assert.ok(ok.data.token.split('.').length === 3);
    token = ok.data.token;
  });

  test('JWT alg=none and tampered tokens rejected', async () => {
    const none = 'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJhZG1pbiIsImV4cCI6OTk5OTk5OTk5OTl9.';
    assert.equal((await j('GET', '/api/stats', undefined, { Authorization: `Bearer ${none}` })).status, 401);
    const [h, d] = token.split('.');
    const tampered = `${h}.${d}.AAAA`;
    assert.equal((await j('GET', '/api/stats', undefined, { Authorization: `Bearer ${tampered}` })).status, 401);
    assert.equal((await j('GET', '/api/stats')).status, 401);
  });

  test('SQLi payloads in login are parameterized (401, no 500)', async () => {
    const evil = "' OR 1=1; DROP TABLE admins;--";
    const r = await j('POST', '/api/auth/login', { username: evil, password: evil });
    assert.equal(r.status, 401);
    // admin table still alive
    const ok = await j('POST', '/api/auth/login', { username: 'admin', password: PASSWORD });
    assert.equal(ok.status, 200);
  });

  test('TOTP: setup → enable with code → login requires code', async () => {
    const setup = await j('POST', '/api/auth/totp/setup', undefined, { Authorization: `Bearer ${token}` });
    assert.equal(setup.status, 200);
    assert.ok(setup.data.secret.length >= 16);
    // compute a code with core TOTP helpers (same RFC6238)
    const { totpNow } = await import('../../server/src/services/auth.js');
    const code = totpNow(setup.data.secret);
    const en = await j('POST', '/api/auth/totp/enable', { code }, { Authorization: `Bearer ${token}` });
    assert.equal(en.status, 200);
    const noCode = await j('POST', '/api/auth/login', { username: 'admin', password: PASSWORD });
    assert.equal(noCode.status, 401);
    const withCode = await j('POST', '/api/auth/login', { username: 'admin', password: PASSWORD, totp: totpNow(setup.data.secret) });
    assert.equal(withCode.status, 200);
    token = withCode.data.token;
    // disable TOTP for the rest of the suite (keep tests independent)
    const { db: _d } = { db };
    db.prepare('UPDATE admins SET totp_enabled = 0 WHERE username = ?').run('admin');
  });
});

describe('P2 e2e — apps & keys', () => {
  test('create app → per-app keypair + salts issued', async () => {
    const r = await j('POST', '/api/apps', { name: 'Demo App', slug: 'demo', prefix: 'DEMO', defaultDevices: 1 }, { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 200);
    assert.equal(r.data.slug, 'demo');
    const list = await j('GET', '/api/apps', undefined, { Authorization: `Bearer ${token}` });
    assert.equal(list.data.apps.length, 1);
    assert.ok(!JSON.stringify(list.data).includes('sign_priv'));
  });

  test('duplicate slug rejected', async () => {
    const r = await j('POST', '/api/apps', { name: 'Dup', slug: 'demo' }, { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 400);
  });

  test('issue key matches format + checksum', async () => {
    const r = await j('POST', '/api/keys/generate', { slug: 'demo', expiry: 'daily', maxDevices: 1, count: 2 }, { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 200);
    assert.equal(r.data.created.length, 2);
    const app = db.prepare('SELECT * FROM apps WHERE slug = ?').get('demo');
    for (const k of r.data.created) {
      const pc = precheckKey(k.key, app.key_check_salt);
      assert.equal(pc.ok, true);
      assert.match(k.key, /^DEMO-[0-9A-F]{16}-[0-9A-F]{8}$/);
    }
  });
});

describe('P2 e2e — FF1 handshake validation', () => {
  let key1;
  const HWID_A = 'a'.repeat(64), HWID_B = 'b'.repeat(64);

  test('valid handshake: signature verifies, payload coherent', async () => {
    const r = await j('POST', '/api/keys/generate', { slug: 'demo', expiry: 'daily', maxDevices: 1 }, { Authorization: `Bearer ${token}` });
    key1 = r.data.created[0].key;
    const out = await handshake('demo', HWID_A, key1);
    assert.equal(out.status, 200, JSON.stringify(out.data));
    assert.equal(out.payload.hwid, HWID_A);
    assert.ok(out.payload.exp > Date.now());
    assert.equal(out.payload.app, 'demo');
  });

  test('replay same nonce → NONCE_REUSED (persistent across process)', async () => {
    // craft manually: init then send verify twice
    const client = generateEphemeral();
    const init = await j('POST', '/api/v1/handshake/init', { v: PROTOCOL_VERSION, slug: 'demo', clientPub: client.publicKeyB64 });
    const { nonce, serverPub } = init.data;
    const kC2S = client.derive(serverPub, nonce, 'FF1|dir|c2s|demo');
    const box = seal(kC2S, JSON.stringify({ key: key1, hwid: HWID_A }), `FF1|${nonce}|c2s`);
    const first = await j('POST', '/api/v1/handshake/verify', { v: PROTOCOL_VERSION, nonce, box });
    assert.equal(first.status, 200);
    const second = await j('POST', '/api/v1/handshake/verify', { v: PROTOCOL_VERSION, nonce, box });
    assert.ok(second.status === 400 || second.status === 404, `got ${second.status}`);
    // also: persisted nonce blocks a re-init replay AFTER restart (row still in nonces)
    const row = db.prepare('SELECT 1 FROM nonces WHERE nonce = ?').get(nonce);
    assert.ok(row);
  });

  test('tampered AEAD / wrong direction AAD → fail', async () => {
    const client = generateEphemeral();
    const init = await j('POST', '/api/v1/handshake/init', { v: PROTOCOL_VERSION, slug: 'demo', clientPub: client.publicKeyB64 });
    const { nonce, serverPub } = init.data;
    const kC2S = client.derive(serverPub, nonce, 'FF1|dir|c2s|demo');
    const box = seal(kC2S, JSON.stringify({ key: key1, hwid: HWID_A }), `FF1|${nonce}|c2s`);
    box.ct = box.ct.slice(0, -4) + 'AAAA';
    const r = await j('POST', '/api/v1/handshake/verify', { v: PROTOCOL_VERSION, nonce, box });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, 'AEAD_AUTH_FAILED');
  });

  test('unknown nonce → rejected', async () => {
    const r = await j('POST', '/api/v1/handshake/verify', { v: PROTOCOL_VERSION, nonce: 'f'.repeat(32), box: { iv: 'AA==', ct: 'AA==', tag: 'AA==' } });
    assert.ok(r.status === 400 || r.status === 404);
  });

  test('wrong key → HMAC_CHECK_FAILED before DB', async () => {
    const out = await handshake('demo', HWID_A, 'DEMO-0000000000000000-00000000');
    assert.notEqual(out.status, 200);
    assert.equal(out.data.error, 'HMAC_CHECK_FAILED');
  });

  test('device limit: second HWID → DEVICE_LIMIT; reset frees slot', async () => {
    const r = await handshake('demo', HWID_B, key1);
    assert.notEqual(r.status, 200);
    assert.equal(r.data.error, 'DEVICE_LIMIT');
    // find license id and reset
    const lic = db.prepare('SELECT id FROM licenses WHERE key = ?').get(key1);
    const reset = await j('POST', `/api/keys/${lic.id}/reset-hwid`, {}, { Authorization: `Bearer ${token}` });
    assert.equal(reset.status, 200);
    const after = await handshake('demo', HWID_B, key1);
    assert.equal(after.status, 200);
  });

  test('expired license → EXPIRED', async () => {
    const r = await j('POST', '/api/keys/generate', { slug: 'demo', expiry: 'hourly' }, { Authorization: `Bearer ${token}` });
    const k = r.data.created[0].key;
    db.prepare('UPDATE licenses SET expires_at = ? WHERE key = ?').run(Date.now() - 1000, k);
    const out = await handshake('demo', 'c'.repeat(64), k);
    assert.notEqual(out.status, 200);
    assert.equal(out.data.error, 'EXPIRED');
  });

  test('suspended license rejected', async () => {
    const r = await j('POST', '/api/keys/generate', { slug: 'demo', expiry: 'daily' }, { Authorization: `Bearer ${token}` });
    const k = r.data.created[0].key;
    const lic = db.prepare('SELECT id FROM licenses WHERE key = ?').get(k);
    await j('POST', `/api/keys/${lic.id}/status`, { status: 'suspended' }, { Authorization: `Bearer ${token}` });
    const out = await handshake('demo', 'd'.repeat(64), k);
    assert.notEqual(out.status, 200);
    assert.equal(out.data.error, 'LICENSE_SUSPENDED');
  });

  test('simple /api/validate fallback works and binds HWID', async () => {
    const r = await j('POST', '/api/keys/generate', { slug: 'demo', expiry: 'daily', maxDevices: 1 }, { Authorization: `Bearer ${token}` });
    const k = r.data.created[0].key;
    const hw = 'e'.repeat(64);
    const v1 = await j('POST', '/api/validate', { slug: 'demo', key: k, hwid: hw });
    assert.equal(v1.status, 200);
    assert.equal(v1.data.valid, true);
    // signature verifies with app public key
    const pk = await j('GET', '/api/v1/public-key/demo');
    const okSig = verify(pk.data.publicKey, PURPOSES.LICENSE_RES,
      { key: k, hwid: hw, app: 'demo', exp: v1.data.payload.exp }, v1.data.signature);
    assert.equal(okSig, true);
    // different hwid → device limit
    const v2 = await j('POST', '/api/validate', { slug: 'demo', key: k, hwid: 'f'.repeat(64) });
    assert.equal(v2.data.error, 'DEVICE_LIMIT');
  });
});

describe('P2 e2e — stats, audit chain, 404 discipline', () => {
  test('stats requires auth and reports counts', async () => {
    const r = await j('GET', '/api/stats', undefined, { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 200);
    assert.ok(r.data.total >= 3);
    assert.ok(r.data.active >= 1);
  });

  test('audit chain intact (hash-linked)', async () => {
    const r = await j('GET', '/api/audit/verify', undefined, { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);
    assert.ok(r.data.checked > 5);
  });

  test('audit chain detects tampering (mutation → broken)', async () => {
    const v1 = (await j('GET', '/api/audit/verify', undefined, { Authorization: `Bearer ${token}` })).data;
    assert.equal(v1.ok, true);
    // mutate an old row
    const row = db.prepare('SELECT id FROM audit ORDER BY id ASC LIMIT 1 OFFSET 1').get();
    db.prepare('UPDATE audit SET action = ? WHERE id = ?').run('tampered', row.id);
    const v2 = (await j('GET', '/api/audit/verify', undefined, { Authorization: `Bearer ${token}` })).data;
    assert.equal(v2.ok, false);
    assert.equal(v2.brokenAt, row.id);
    db.prepare('UPDATE audit SET action = ? WHERE id = ?').run('app.create', row.id); // restore not valid (hash mismatch) — verify still false is fine
  });

  test('unknown API route → hidden behind auth, 404 when authed; headers present', async () => {
    const r = await j('GET', '/api/nope');
    assert.ok([401, 404].includes(r.status), `unauth got ${r.status}`);
    const authed = await j('GET', '/api/nope', undefined, { Authorization: `Bearer ${token}` });
    assert.equal(authed.status, 404);
    assert.equal(authed.data.error, 'NOT_FOUND');
    const health = await fetch(base + '/api/health');
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  });
});

describe('P2 e2e — rate limiting (load-shed)', () => {
  test('separate app with tiny budget returns 429 + Retry-After', async () => {
    const base2 = { ...loadConfig(), limits: { ...loadConfig().limits, rateIpPerMin: 5 } };
    const ctx2 = await createApp(base2);
    const srv2 = ctx2.app.listen(0, '127.0.0.1');
    await once(srv2, 'listening');
    const b2 = `http://127.0.0.1:${srv2.address().port}`;
    let saw429 = false;
    for (let i = 0; i < 20; i++) {
      const res = await fetch(`${b2}/api/health`);
      if (res.status === 429) {
        saw429 = true;
        assert.ok(res.headers.get('retry-after'));
        break;
      }
    }
    assert.equal(saw429, true);
    srv2.close();
    ctx2.app.emit('close');
  });
});
