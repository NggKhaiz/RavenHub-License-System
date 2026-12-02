/**
 * Phase 4a — onboarding walkthrough (≤3 bước).
 *
 * Contract: from a FRESH instance to a WORKING license key in exactly
 * three mutating calls —
 *   1. POST /api/auth/bootstrap   (create the first admin)
 *   2. POST /api/apps             (create an app)
 *   3. POST /api/keys/generate    (issue the first key)
 * …and the key must then actually VALIDATE end-to-end (handshake-free
 * simple validate) — "created" alone is not onboarding.
 *
 * Also proves the discoverable entry points a brand-new operator hits:
 * health, landing, panel, and the bootstrap contract (second bootstrap
 * locks).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ADMIN = { username: 'newbie', password: 'Newbie-Pass-77321!' };

describe('Onboarding walkthrough (≤3 steps to first working key)', () => {
  let tmp, server, base;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-onb-'));
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'x.db');
    process.env.RATE_LIMIT_AUTH = '200';
    process.env.RATE_LIMIT_IP = '500';
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    const ctx = await createApp(loadConfig({ withIdentity: true }));
    await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_AUTH', 'RATE_LIMIT_IP']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('fresh instance exposes entry points before any setup', async () => {
    assert.equal((await fetch(`${base}/api/health`)).status, 200, 'health answers');
    assert.equal((await fetch(`${base}/`)).status, 200, 'landing answers');
    assert.equal((await fetch(`${base}/panel/`)).status, 200, 'panel answers');
    // probe the bootstrap route WITHOUT consuming the one-shot slot:
    // invalid username →400 means the route is live and the slot is intact
    const probe = await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'BAD USERNAME!', password: 'x' }),
    });
    assert.equal(probe.status, 400, `bootstrap route live (400 on bad input), got ${probe.status}`);
  });

  test('walkthrough: bootstrap → app → key → key validates (exactly3 mutating calls)', async () => {
    // ── step 1: first admin ──
    const s1 = await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(ADMIN),
    });
    assert.equal(s1.status, 200, 'step1 bootstrap');
    const { token } = await s1.json();
    assert.ok(token, 'step1 yields an access token');
    const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, Origin: base };

    // ── step 2: first app ──
    const s2 = await fetch(`${base}/api/apps`, {
      method: 'POST', headers: H, body: JSON.stringify({ name: 'My First App', slug: 'my-app' }),
    });
    assert.equal(s2.status, 200, 'step2 create app');
    const app = await s2.json();
    assert.equal(app.slug, 'my-app');

    // ── step 3: first key ──
    const s3 = await fetch(`${base}/api/keys/generate`, {
      method: 'POST', headers: H, body: JSON.stringify({ slug: 'my-app', expiry: 'monthly' }),
    });
    assert.equal(s3.status, 200, 'step3 issue key');
    const gen = await s3.json();
    const key = gen.created?.[0]?.key;
    assert.ok(key && key.startsWith('FOX-'), `got a key: ${key}`);

    // ── proof: the key actually works (no extra setup steps needed) ──
    const hwid = 'cc'.repeat(32);
    const v = await fetch(`${base}/api/v1/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ slug: 'my-app', key, hwid }),
    });
    assert.equal(v.status, 200, 'validate endpoint answers');
    const res = await v.json();
    assert.equal(res.valid, true, `fresh key must validate, got ${JSON.stringify(res)}`);
  });

  test('bootstrap is one-shot: a second attempt →403 SETUP_LOCKED', async () => {
    const again = await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'ghost', password: 'Ghost-Pass-77321!' }),
    });
    assert.equal(again.status, 403);
    assert.equal((await again.json()).error, 'SETUP_LOCKED');
  });
});
