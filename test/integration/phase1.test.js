/**
 * Phase 1a — license/validate logic sweep (ROADMAP §1a).
 * Attack/boundary lens per REBUILD-PLAN §7: every bug found gets a repro
 * test first (RED), then the fix turns it GREEN.
 *
 * BUG-003  simpleValidate ignores app.status (federation can disable an
 *          app; handshake blocks it, simple endpoint did not).
 * BUG-004  simpleValidate hwids parse lacks Array.isArray → corrupted
 *          non-array JSON crashes with TypeError → 500.
 * BUG-005  admin keys/:id/status + reset-hwid return {ok:true} for
 *          NON-EXISTENT ids (changes=0) and audit an action that never
 *          happened → must 404.
 * BUG-006  simpleValidate signs a 4-field subset while the documented
 *          contract (api.md) shows signature over the full payload →
 *          any verifier following the docs fails.
 *
 * Plus boundary regressions that must stay green: exact-expiry, status
 * transitions, device limit, cross-app key isolation, hwid format.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { verify, PURPOSES } from '../../packages/core/src/index.js';

describe('Phase 1a · license/validate sweep', () => {
  let server, base, tmp, token, db;
  const SLUG = 'p1a-app';
  let keyA, keyB, keyC; // A: general, B: device-limit, C: corrupt-hwids

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p1a-'));
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'x.db');
    process.env.RATE_LIMIT_AUTH = '100';
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    const ctx = await createApp(loadConfig({ withIdentity: true }));
    await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
    base = `http://127.0.0.1:${server.address().port}`;

    const boot = await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'p1aadmin', password: 'Phase1a-Pass-77321!' }),
    });
    assert.equal(boot.status, 200);
    token = (await boot.json()).token;

    const admin = (p, body) => fetch(`${base}/api${p}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const app = await admin('/apps', { name: 'Phase1a App', slug: SLUG });
    assert.equal(app.status, 200);
    const issued = await admin('/keys/generate', { slug: SLUG, expiry: 'monthly', count: 3 });
    assert.equal(issued.status, 200);
    const created = (await issued.json()).created;
    [keyA, keyB, keyC] = [created[0].key, created[1].key, created[2].key];

    db = new Database(process.env.DB_PATH);
    db.pragma('busy_timeout = 3000');
  });

  after(() => {
    server?.close();
    db?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_AUTH']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const hwid = (c) => c.repeat(64).slice(0, 64);
  const validate = (slug, key, device) => fetch(`${base}/api/v1/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ slug, key, hwid: device }),
  });

  // ── BUG-003 ─────────────────────────────────────────────────────
  test('BUG-003: disabled app rejects simple validate (federation status)', async () => {
    // control: handshake init already blocks disabled apps
    db.prepare('UPDATE apps SET status = ? WHERE slug = ?').run('disabled', SLUG);
    const init = await fetch(`${base}/api/v1/handshake/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ v: 1, slug: SLUG, clientPub: 'A'.repeat(44) }),
    });
    assert.equal(init.status, 400, 'handshake must reject disabled app');

    // BUG: simple endpoint kept validating disabled apps
    const res = await validate(SLUG, keyA, hwid('a'));
    assert.equal(res.status, 400, 'simple validate must reject disabled app');
    assert.equal((await res.json()).error, 'INVALID_FORMAT');

    db.prepare('UPDATE apps SET status = ? WHERE slug = ?').run('active', SLUG);
    const ok = await validate(SLUG, keyA, hwid('a'));
    assert.equal(ok.status, 200, 'active app validates again after restore');
  });

  // ── BUG-004 ─────────────────────────────────────────────────────
  test('BUG-004: corrupted non-array hwids → graceful rebind, not 500', async () => {
    db.prepare('UPDATE licenses SET hwids = ? WHERE key = ?').run('5', keyC); // JSON number
    const res = await validate(SLUG, keyC, hwid('c'));
    assert.equal(res.status, 200, `expected graceful handling, got ${res.status}: ${JSON.stringify(await res.json())}`);
    const row = db.prepare('SELECT hwids FROM licenses WHERE key = ?').get(keyC);
    assert.deepEqual(JSON.parse(row.hwids), [hwid('c')], 'rebuilt as array with the new device');
  });

  // ── BUG-005 ─────────────────────────────────────────────────────
  test('BUG-005: keys/:id/status on missing id → 404, no phantom audit', async () => {
    const before = db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'license.status'").get().n;
    const res = await fetch(`${base}/api/keys/999999999/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(res.status, 404, `expected 404 for missing id, got ${res.status}`);
    const afterN = db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'license.status'").get().n;
    assert.equal(afterN, before, 'no audit entry for an action that never happened');
  });

  test('BUG-005b: reset-hwid on missing id → 404', async () => {
    const res = await fetch(`${base}/api/keys/999999999/reset-hwid`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 404, `expected 404, got ${res.status}`);
  });

  // ── BUG-006 ─────────────────────────────────────────────────────
  test('BUG-006: signature verifies over the full documented payload', async () => {
    const res = await validate(SLUG, keyA, hwid('a'));
    assert.equal(res.status, 200);
    const { payload, signature, pub } = await res.json();
    // contract per docs-site/src/content/docs/api.md — verifier gets ONLY
    // payload+signature+pub, so the signature must cover exactly `payload`.
    assert.equal(
      verify(pub, PURPOSES.LICENSE_RES, payload, signature),
      true,
      'signature must verify over the full documented payload'
    );
    for (const f of ['key', 'hwid', 'app', 'exp', 'iat', 'ttlHours', 'v']) {
      assert.ok(f in payload, `payload.${f} missing`);
    }
  });

  // ── boundary regressions (must stay green) ──────────────────────
  test('boundary: expires_at == now is EXPIRED (inclusive)', async () => {
    db.prepare('UPDATE licenses SET expires_at = ? WHERE key = ?').run(Date.now(), keyA);
    const res = await validate(SLUG, keyA, hwid('a'));
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'EXPIRED');
    db.prepare('UPDATE licenses SET expires_at = ? WHERE key = ?').run(Date.now() + 86_400_000, keyA);
  });

  test('boundary: suspended and revoked keys rejected with exact codes', async () => {
    db.prepare('UPDATE licenses SET status = ? WHERE key = ?').run('suspended', keyA);
    let res = await validate(SLUG, keyA, hwid('a'));
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'LICENSE_SUSPENDED');

    db.prepare('UPDATE licenses SET status = ? WHERE key = ?').run('revoked', keyA);
    res = await validate(SLUG, keyA, hwid('a'));
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'LICENSE_REVOKED');

    db.prepare('UPDATE licenses SET status = ? WHERE key = ?').run('active', keyA);
    res = await validate(SLUG, keyA, hwid('a'));
    assert.equal(res.status, 200, 'back to active → validates');
  });

  test('boundary: device limit enforced exactly at max_devices', async () => {
    db.prepare('UPDATE licenses SET max_devices = 1, hwids = ? WHERE key = ?').run('[]', keyB);
    const first = await validate(SLUG, keyB, hwid('b'));
    assert.equal(first.status, 200, 'first device binds');
    const second = await validate(SLUG, keyB, hwid('d'));
    assert.equal(second.status, 400, 'second device rejected');
    assert.equal((await second.json()).error, 'DEVICE_LIMIT');
    const again = await validate(SLUG, keyB, hwid('b'));
    assert.equal(again.status, 200, 'bound device keeps validating');
  });

  test('boundary: cross-app key isolation (other app salt → HMAC_CHECK_FAILED)', async () => {
    const admin = (p, body) => fetch(`${base}/api${p}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    await admin('/apps', { name: 'Other App', slug: 'p1a-other' });
    const other = await admin('/keys/generate', { slug: 'p1a-other', expiry: 'monthly' });
    const otherKey = (await other.json()).created[0].key;
    const res = await validate(SLUG, otherKey, hwid('e'));
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'HMAC_CHECK_FAILED', 'foreign key must fail precheck');
  });

  test('boundary: malformed hwid rejected (not 64-hex)', async () => {
    const res = await validate(SLUG, keyA, 'not-a-hwid');
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'INVALID_FORMAT');
  });
});
