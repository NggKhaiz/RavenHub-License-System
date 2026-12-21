/**
 * PLAN-MAX-HARDEN B — backend security upgrades:
 *   B1 TOTP login replay (single-use claim per timestep)
 *   B2 refresh-token reuse detection → revoke ALL sessions + audit
 *   B3 per-username login throttle (10 fails / 10 min → 429)
 *   B4 CSP on /site + static dotfiles ignored
 *   B5 production env-secret strength (fail-closed boot)
 * Harness mirrors free-claim.test.js (isolated DB before config loads).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-authmax-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'authmax.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500'; // IP budget high — B3 binds per USERNAME
process.env.RATE_LIMIT_VALIDATE = '100000';

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');
const { deriveSignSecret } = await import('../../server/src/middleware/index.js');
const { signHeaders } = await import('../../packages/cli/src/sign.js');
const { totpNow, totpSecret } = await import('../../server/src/services/auth.js');

const PASSWORD = 'FoxForge!2026#secure';

let srv, base, config, token, bootCookie, totpSecretVal;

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
    body: JSON.stringify(body ?? {}),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data, headers: res.headers };
}

async function login(username, password, totp) {
  const body = { username, password };
  if (totp !== undefined) body.totp = totp;
  return post('/api/auth/login', body);
}

async function refresh(cookie) {
  const res = await fetch(base + '/api/auth/refresh', {
    method: 'POST',
    headers: cookie ? { Cookie: cookie } : {},
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') || '' };
}

before(async () => {
  config = loadConfig({ withIdentity: true });
  const central = await createApp(config);
  srv = central.app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  base = `http://127.0.0.1:${srv.address().port}`;

  const res = await fetch(base + '/api/auth/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD }),
  });
  const boot = await res.json();
  token = boot?.token;
  assert.ok(token, 'bootstrap token: ' + JSON.stringify(boot));
  bootCookie = (res.headers.get('set-cookie') || '').split(';')[0];
  assert.match(bootCookie, /^ff_rt=/);
});

after(async () => {
  srv?.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe('B4: static security headers', () => {
  test('/site asset carries CSP', async () => {
    const res = await fetch(base + '/site/landing.css');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') || '', /default-src 'self'/);
  });

  test('/panel carries CSP', async () => {
    const res = await fetch(base + '/panel/');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
  });

  test('static mounts ignore dotfiles', async () => {
    const dot = path.join(config.root, 'site', '.ffdot-probe');
    fs.writeFileSync(dot, 'secret');
    try {
      const res = await fetch(base + '/site/.ffdot-probe');
      assert.equal(res.status, 404, 'dotfile must not be served');
    } finally {
      fs.rmSync(dot, { force: true });
    }
  });
});

describe('B2: refresh-token reuse detection', () => {
  test('replaying a rotated cookie kills every session + audits', async () => {
    const r1 = await refresh(bootCookie);
    assert.equal(r1.status, 200, 'first rotation works');
    const cookie1 = r1.setCookie.split(';')[0];
    assert.match(cookie1, /^ff_rt=/);
    assert.notEqual(cookie1, bootCookie, 'rotation issues a fresh cookie');

    // replay the OLD (rotated) cookie →401 + revokeAll side effect
    const reuse = await refresh(bootCookie);
    assert.equal(reuse.status, 401, 'reused token rejected');

    // the NEW cookie must be dead too — reuse detection revoked the family
    const afterKill = await refresh(cookie1);
    assert.equal(afterKill.status, 401, 'reuse detection revoked the whole family');

    const log = await sj('GET', '/api/audit?limit=100');
    assert.ok(log.data?.entries?.some((e) => e.action === 'auth.refresh-reuse'),
      'audit chain records auth.refresh-reuse');
  });
});

describe('B1: TOTP login replay protection', () => {
  test('one code = one login; replay and pre-claim failures behave', async () => {
    // enroll + enable 2FA
    const setup = await sj('POST', '/api/auth/totp/setup', {});
    assert.equal(setup.status, 200, JSON.stringify(setup.data));
    totpSecretVal = setup.data.secret;
    const code = totpNow(totpSecretVal);
    const en = await sj('POST', '/api/auth/totp/enable', { code });
    assert.equal(en.status, 200, 'enable with live code');

    // wrong code → 401, and must NOT consume the real code
    const wrong = code === '999999' ? '888888' : '999999';
    const bad = await login('admin', PASSWORD, wrong);
    assert.equal(bad.status, 401, 'wrong code rejected');

    // real code → 200 (first use)
    const live = totpNow(totpSecretVal);
    const ok = await login('admin', PASSWORD, live);
    assert.equal(ok.status, 200, 'first use of live code passes: ' + JSON.stringify(ok.data));

    // SAME code again in the same timestep → 401 (replay blocked)
    const replay = await login('admin', PASSWORD, live);
    assert.equal(replay.status, 401, 'replayed code rejected');

    // roll2FA back off (re-setup resets totp_enabled=0) so later tests
    // can log in password-only — uses plain verify (authenticated step-up)
    const roll = await sj('POST', '/api/auth/totp/setup', { code: totpNow(totpSecretVal) });
    assert.equal(roll.status, 200, 'legit re-setup with current code');
  });
});

describe('B3: per-username login throttle', () => {
  test('10 fails / 10 min trips429 with Retry-After; other users unaffected', async () => {
    for (let i = 0; i < 10; i++) {
      const r = await login('throttle-probe', 'definitely-wrong-pass');
      assert.equal(r.status, 401, `fail ${i + 1} stays 401`);
    }
    // 11th attempt — even with the RIGHT password the account is locked
    const locked = await login('throttle-probe', PASSWORD);
    assert.equal(locked.status, 429, 'throttled');
    assert.ok(Number(locked.headers.get('retry-after')) > 0, 'Retry-After set');

    // the real admin is unaffected (separate username counter)
    const admin = await login('admin', PASSWORD);
    assert.equal(admin.status, 200, 'admin login unaffected');

    const log = await sj('GET', '/api/audit?limit=100');
    assert.ok(log.data?.entries?.some((e) => e.action === 'auth.login-throttled'),
      'audit chain records auth.login-throttled');
  });
});

describe('B5: production secret strength', () => {
  test('short env secrets fail the boot in production', () => {
    const restore = { NODE_ENV: process.env.NODE_ENV, JWT_SECRET: process.env.JWT_SECRET, SESSION_PEPPER: process.env.SESSION_PEPPER };
    try {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'short';
      delete process.env.SESSION_PEPPER;
      assert.throws(() => loadConfig(), /JWT_SECRET must be at least 32/);

      process.env.JWT_SECRET = 'a'.repeat(64);
      process.env.SESSION_PEPPER = 'p';
      assert.throws(() => loadConfig(), /SESSION_PEPPER must be at least 32/);

      process.env.SESSION_PEPPER = 'p'.repeat(64);
      const c = loadConfig();
      assert.equal(c.env, 'production', 'strong secrets boot fine');
      assert.ok(c.jwtSecret.length >= 64);
    } finally {
      if (restore.NODE_ENV === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = restore.NODE_ENV;
      if (restore.JWT_SECRET === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = restore.JWT_SECRET;
      if (restore.SESSION_PEPPER === undefined) delete process.env.SESSION_PEPPER; else process.env.SESSION_PEPPER = restore.SESSION_PEPPER;
    }
  });
});
