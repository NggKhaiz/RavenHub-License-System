/**
 * Phase 1b — auth/session sweep (ROADMAP §1b).
 * Attack/boundary lens (REBUILD-PLAN §7): repro first (RED), fix → GREEN.
 *
 * BUG-007  /auth/refresh revoked the old cookie but never issued a new
 *          one → the documented "rotate the refresh cookie" contract died
 *          after ONE refresh (panel re-login every JWT TTL).
 * BUG-008  POST /totp/setup while 2FA is enabled silently reset
 *          totp_enabled=0 with NO proof of possession → stolen access
 *          token could silently downgrade 2FA (panel hides the button,
 *          but the API is directly reachable).
 * BUG-009  verifyJWT accepted exp == now (RFC 7519 requires now < exp).
 * BUG-010  totpVerify THREW on a corrupt base32 secret → 500 at login
 *          instead of failing closed (same class as BUG-004).
 * BUG-012  password change did not require the 2FA code when 2FA is on →
 *          a stolen session + phished password could rotate the password;
 *          with no recovery flow that is a permanent lockout.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signJWT, verifyJWT, totpNow, totpVerify } from '../../server/src/services/auth.js';

describe('Phase 1b · auth/session sweep', () => {
  let server, base, tmp, token;
  const USER = 'p1badmin';
  const PASS = 'Phase1b-Pass-77321!';
  let currentTotpSecret = null;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p1b-'));
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'x.db');
    process.env.RATE_LIMIT_AUTH = '500';
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    const ctx = await createApp(loadConfig({ withIdentity: true }));
    await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
    base = `http://127.0.0.1:${server.address().port}`;
    const boot = await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: USER, password: PASS }),
    });
    assert.equal(boot.status, 200);
    token = (await boot.json()).token;
  });

  after(() => {
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_AUTH']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const post = (p, body, headers = {}) => fetch(`${base}/api${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base, ...headers },
    body: JSON.stringify(body ?? {}),
  });
  const cookieOf = (res) => {
    const c = res.headers.getSetCookie().find((x) => x.startsWith('ff_rt='));
    return c ? c.split(';')[0] : null;
  };
  const login = async () => {
    const r = await post('/auth/login', { username: USER, password: PASS });
    assert.equal(r.status, 200);
    return { token: (await r.json()).token, cookie: cookieOf(r) };
  };
  /** enable 2FA fresh and return the live secret */
  const enableTotp = async () => {
    const s = (await (await post('/auth/totp/setup', {}, { Authorization: `Bearer ${token}` })).json());
    currentTotpSecret = s.secret;
    const code = totpNow(currentTotpSecret);
    const e = await post('/auth/totp/enable', { code }, { Authorization: `Bearer ${token}` });
    assert.equal(e.status, 200, 'totp enable');
    return currentTotpSecret;
  };
  const disableTotp = async () => {
    // re-setup without proof is exactly what BUG-008 blocks — use the
    // legitimate path (valid current code) to return to a clean state
    const r = await post('/auth/totp/setup', { code: totpNow(currentTotpSecret) },
      { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 200, 'legit re-setup with current code');
    currentTotpSecret = (await r.json()).secret;
    // leave DISABLED (setup resets enabled=0) for subsequent tests
  };

  // ── BUG-007 ─────────────────────────────────────────────────────
  test('BUG-007: refresh rotates the cookie — chain survives, replay dies', async () => {
    const { cookie: c1 } = await login();
    assert.ok(c1, 'login issues ff_rt');

    const r1 = await post('/auth/refresh', null, { Cookie: c1 });
    assert.equal(r1.status, 200, 'first refresh works');
    const c2 = cookieOf(r1);
    assert.ok(c2, 'refresh must ROTATE the cookie (docs: "Rotate the refresh cookie")');
    assert.notEqual(c2, c1, 'rotation issues a fresh cookie');

    const r2 = await post('/auth/refresh', null, { Cookie: c2 });
    assert.equal(r2.status, 200, `second refresh must work with rotated cookie, got ${r2.status}`);
    const c3 = cookieOf(r2);
    assert.ok(c3, 'second rotation issues another cookie');

    const r3 = await post('/auth/refresh', null, { Cookie: c3 });
    assert.equal(r3.status, 200, 'third refresh still alive (continuous session)');

    const replay = await post('/auth/refresh', null, { Cookie: c1 });
    assert.equal(replay.status, 401, 'replaying a revoked cookie stays dead');
  });

  // ── BUG-008 ─────────────────────────────────────────────────────
  test('BUG-008: re-setup while 2FA ON requires current code (no downgrade)', async () => {
    await enableTotp();
    const me1 = await (await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(me1.totpEnabled, true, 'precondition: 2FA on');

    // attack: stolen token, no code → must NOT silently disable 2FA
    const attack = await post('/auth/totp/setup', {}, { Authorization: `Bearer ${token}` });
    assert.equal(attack.status, 401, `re-setup without code must be refused, got ${attack.status}`);
    assert.equal((await attack.json()).error, 'TOTP_INVALID');
    const me2 = await (await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(me2.totpEnabled, true, '2FA still on after refused downgrade');

    // legit re-enrollment: prove possession of the current code
    const legit = await post('/auth/totp/setup', { code: totpNow(currentTotpSecret) },
      { Authorization: `Bearer ${token}` });
    assert.equal(legit.status, 200, 'current code proves possession');
    currentTotpSecret = (await legit.json()).secret;
    const me3 = await (await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(me3.totpEnabled, false, 'fresh enrollment starts disabled until re-enable');

    // back to enabled for the BUG-012 test
    const code = totpNow(currentTotpSecret);
    const e = await post('/auth/totp/enable', { code }, { Authorization: `Bearer ${token}` });
    assert.equal(e.status, 200);
  });

  // ── BUG-010 ─────────────────────────────────────────────────────
  test('BUG-010: totpVerify fails closed on corrupt secret (never throws)', () => {
    assert.equal(totpVerify('!!!not-base32!!!', '123456'), false, 'corrupt secret → false, not throw');
    assert.equal(totpVerify('', '123456'), false, 'empty secret → false');
    // valid path still works
    const s = totpNow('JBSWY3DPEHPK3PXP');
    assert.equal(totpVerify('JBSWY3DPEHPK3PXP', s), true, 'valid secret verifies');
  });

  // ── BUG-009 ─────────────────────────────────────────────────────
  test('BUG-009: JWT with exp == now is rejected (RFC 7519: now < exp)', () => {
    const secret = 'boundary-secret';
    const nowSec = Math.floor(Date.now() / 1000);
    const boundary = signJWT({ sub: 'x', exp: nowSec }, secret, 0); // exp forced to now
    assert.equal(verifyJWT(boundary, secret), null, 'exp == now must be expired');
    const fresh = signJWT({ sub: 'x' }, secret, 60);
    assert.ok(verifyJWT(fresh, secret), 'future exp still valid');
  });

  // ── BUG-012 ─────────────────────────────────────────────────────
  test('BUG-012: password change requires 2FA code when 2FA is on', async () => {
    // 2FA is enabled by the previous test
    const me = await (await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(me.totpEnabled, true, 'precondition: 2FA on');

    // stolen session + phished password, NO totp code → refused
    const noCode = await post('/auth/password', { current: PASS, next: 'Hijacked-Pass-99999!' },
      { Authorization: `Bearer ${token}` });
    assert.equal(noCode.status, 401, `password change without 2FA code must fail, got ${noCode.status}`);
    assert.equal((await noCode.json()).error, 'TOTP_INVALID');

    // wrong current password → password error wins (no oracle on totp)
    const wrongPw = await post('/auth/password', { current: 'not-the-pass-991', next: 'Hijacked-Pass-99999!', totp: totpNow(currentTotpSecret) },
      { Authorization: `Bearer ${token}` });
    assert.equal(wrongPw.status, 401);
    assert.equal((await wrongPw.json()).error, 'UNAUTHORIZED');

    // correct password + live code → rotates
    const NEW = 'Phase1b-Rotated-55432!';
    const ok = await post('/auth/password', { current: PASS, next: NEW, totp: totpNow(currentTotpSecret) },
      { Authorization: `Bearer ${token}` });
    assert.equal(ok.status, 200, `legit change with code must pass, got ${ok.status}: ${JSON.stringify(await ok.json())}`);

    // new password + totp logs in; old password rejected
    const old = await post('/auth/login', { username: USER, password: PASS, totp: totpNow(currentTotpSecret) });
    assert.equal(old.status, 401, 'old password dead');
    const fresh = await post('/auth/login', { username: USER, password: NEW, totp: totpNow(currentTotpSecret) });
    assert.equal(fresh.status, 200, 'new password + 2FA logs in');
  });
});
