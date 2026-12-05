/**
 * Account settings security: password rotation.
 * Contract: JWT required; wrong current → 401 UNAUTHORIZED; weak next →
 * 400 WEAK_PASSWORD; success → old password dead, new works, all refresh
 * sessions revoked (other devices must sign in again), audit chain records
 * the change.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('password rotation (POST /api/auth/password)', () => {
  let server, base, tmp, token;
  const FIRST_USER = 'settingsadmin';
  const FIRST_PASS = 'First-Pass-77321!';

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-settings-'));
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
      body: JSON.stringify({ username: FIRST_USER, password: FIRST_PASS }),
    });
    assert.equal(boot.status, 200);
    token = (await boot.json()).token;
  });
  after(() => {
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_AUTH']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const change = (body, tok = token) => fetch(`${base}/api/auth/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base, ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: JSON.stringify(body),
  });

  test('requires JWT', async () => {
    const res = await change({ current: FIRST_PASS, next: 'Another-Pass-88211!' }, null);
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, 'UNAUTHORIZED');
  });

  test('wrong current password → 401, nothing changes', async () => {
    const res = await change({ current: 'not-the-pass-991', next: 'Another-Pass-88211!' });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, 'UNAUTHORIZED');
    // old password still works
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: FIRST_USER, password: FIRST_PASS }),
    });
    assert.equal(login.status, 200);
  });

  test('weak next password → 400 WEAK_PASSWORD', async () => {
    const res = await change({ current: FIRST_PASS, next: 'short' });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'WEAK_PASSWORD');
  });

  test('success: password rotates, old refresh sessions die, audit records it', async () => {
    // establish a refresh session before rotation
    const refresh = await fetch(`${base}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: 'ff_rt=irrelevant' }, // cookie may be absent; capture real one below
    });
    // issue a real refresh cookie via login
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: FIRST_USER, password: FIRST_PASS }),
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.getSetCookie().find((c) => c.startsWith('ff_rt='));
    assert.ok(setCookie, 'login issues refresh cookie');
    const rt = setCookie.split(';')[0];

    const NEW_PASS = 'Rotated-Pass-55432!';
    const res = await change({ current: FIRST_PASS, next: NEW_PASS });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);

    // old password rejected, new accepted
    const oldLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: FIRST_USER, password: FIRST_PASS }),
    });
    assert.equal(oldLogin.status, 401);
    const newLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: FIRST_USER, password: NEW_PASS }),
    });
    assert.equal(newLogin.status, 200);

    // pre-rotation refresh cookie must be dead (revoked in bulk)
    const reuse = await fetch(`${base}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: rt, Origin: base },
    });
    assert.equal(reuse.status, 401, 'rotation revokes all refresh tokens');

    // audit trail has the event
    const aud = await fetch(`${base}/api/audit?limit=50`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const { entries } = await aud.json();
    assert.ok(entries.some((e) => e.action === 'auth.password-change'), 'audit records change');
  });
});
