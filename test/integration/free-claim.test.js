/**
 * Free-claim ("get key" for learners) — owner-benefit contract:
 *   off (default) → 403 · open → HWID-bound daily key, idempotent per
 *   device, per-IP window trips at the 6th claim, toggle fully audited.
 * Harness mirrors keyless.test.js (isolated DB before config loads).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-claim-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'claim.db');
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
const HWID_C = 'c'.repeat(64);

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
  return { status: res.status, data, headers: res.headers };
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

describe('free claim (get-key)', () => {
  const slug = 'learnapp';
  let keyA = null;

  test('setup: create app (free_claim defaults to off)', async () => {
    const a = await sj('POST', '/api/apps', { name: 'Learn App', slug });
    assert.equal(a.status, 200, JSON.stringify(a.data));
  });

  test('default off → POST /v1/keys/claim → 403 (no slug enumeration)', async () => {
    const r = await post('/api/v1/keys/claim', { slug, hwid: HWID_A });
    assert.equal(r.status, 403, JSON.stringify(r.data));
    assert.equal(r.data.error, 'FORBIDDEN');
    // unknown slug behaves identically
    const u = await post('/api/v1/keys/claim', { slug: 'no-such-app', hwid: HWID_A });
    assert.equal(u.status, 403, JSON.stringify(u.data));
    assert.equal(u.data.error, 'FORBIDDEN');
  });

  test('bad hwid → 400 INVALID_FORMAT', async () => {
    const r = await post('/api/v1/keys/claim', { slug, hwid: 'nothex' });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.equal(r.data.error, 'INVALID_FORMAT');
  });

  test('owner opens claim (audited)', async () => {
    const r = await sj('POST', `/api/apps/${slug}/free-claim`, { mode: 'open' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.freeClaim, 'open');
    const au = await sj('GET', '/api/audit?limit=20');
    const ev = (au.data.entries || []).find((x) => x.action === 'app.free-claim');
    assert.ok(ev, 'app.free-claim audit row');
  });

  test('invalid mode → 400', async () => {
    const r = await sj('POST', `/api/apps/${slug}/free-claim`, { mode: 'unlimited' });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.equal(r.data.error, 'INVALID_FORMAT');
  });

  test('claim → daily HWID-bound key that validates offline', async () => {
    const r = await post('/api/v1/keys/claim', { slug, hwid: HWID_A });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.key, 'key issued');
    assert.equal(r.data.expiry_type, 'daily');
    assert.equal(r.data.reused, false);
    keyA = r.data.key;
    // 24h expiry window (±slack)
    const left = r.data.expires_at - Date.now();
    assert.ok(left > 86_400_000 - 60_000 && left <= 86_400_000, `daily expiry, left=${left}`);
    // validates through the normal pipeline with the claiming hwid
    const v = await post('/api/v1/validate', { slug, key: keyA, hwid: HWID_A });
    assert.equal(v.status, 200, JSON.stringify(v.data));
    assert.equal(v.data.valid, true);
    assert.ok(verify(v.data.pub, PURPOSES.LICENSE_RES, v.data.payload, v.data.signature));
    // wrong device → rejected (device-locked at birth)
    const w = await post('/api/v1/validate', { slug, key: keyA, hwid: HWID_B });
    assert.equal(w.status, 400, JSON.stringify(w.data));
  });

  test('re-claim same hwid → SAME key (idempotent, no stacking)', async () => {
    const r = await post('/api/v1/keys/claim', { slug, hwid: HWID_A });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.key, keyA, 'must reuse the active free key');
    assert.equal(r.data.reused, true);
  });

  test('different hwid → its own key (per-device)', async () => {
    const r = await post('/api/v1/keys/claim', { slug, hwid: HWID_B });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.notEqual(r.data.key, keyA, 'per-device keys');
    assert.equal(r.data.reused, false);
  });

  test('claim after the per-IP window is full → 429 RATE_LIMITED', async () => {
    // window limit = 6/min; tokens already spent: off-claim + unknown-slug
    // + bad-hwid + A + A-reuse + B = 6 → this 7th claim must trip
    const r = await post('/api/v1/keys/claim', { slug, hwid: HWID_C });
    assert.equal(r.status, 429, JSON.stringify(r.data));
    assert.equal(r.data.error, 'RATE_LIMITED');
    assert.ok(r.headers.get('retry-after'), 'Retry-After header required');
  });

  test('owner closes claim → subsequent claims 403 (keys stay valid)', async () => {
    const r = await sj('POST', `/api/apps/${slug}/free-claim`, { mode: 'off' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.freeClaim, 'off');
    // already-issued keys keep validating (revocation is a separate lever)
    const v = await post('/api/v1/validate', { slug, key: keyA, hwid: HWID_A });
    assert.equal(v.status, 200, JSON.stringify(v.data));
    assert.equal(v.data.valid, true);
  });
});
