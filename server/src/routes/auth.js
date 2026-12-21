/**
 * FoxForge auth routes — bootstrap (first admin, permanently locked after),
 * login (password + optional TOTP), rotating refresh, TOTP enrollment.
 */
import express from 'express';
import {
  hashPassword, verifyPassword, signJWT,
  newRefreshToken, sha256hex,
  totpSecret, totpVerify, totpClaim, totpOtpauth,
} from '../services/auth.js';
import { readCookie, makeRefreshCookie, REFRESH_COOKIE, requireJWT, deriveSignSecret } from '../middleware/index.js';
import { RavenError } from '../../../packages/core/src/errors.js';

export function authRoutes({ config, db, audit, rateAuth }) {
  const r = express.Router();
  // ── PLAN-MAX-HARDEN B3: per-username login throttle ──
  // The IP limiter (rateAuth) runs above; this binds sustained attempts to
  // ONE account even when the attacker rotates source IPs. Conservative
  // budget: 10 failures / 10 minutes / username (scrypt makes each attempt
  // CPU-expensive anyway). Success clears the counter.
  const loginFails = new Map(); // username → { n, start, audited }
  const LOGIN_FAIL_MAX = 10;
  const LOGIN_FAIL_WIN_MS = 10 * 60 * 1000;
  const noteLoginFail = (uname) => {
    if (!uname) return;
    const now = Date.now();
    let rec = loginFails.get(uname);
    if (!rec || now - rec.start >= LOGIN_FAIL_WIN_MS) {
      rec = { n: 0, start: now, audited: false };
      loginFails.set(uname, rec);
    }
    rec.n += 1;
    if (rec.n >= LOGIN_FAIL_MAX && !rec.audited) {
      rec.audited = true;
      audit.record(uname, 'auth.login-throttled', uname);
    }
  };

  const q = {
    countAdmins: db.prepare('SELECT COUNT(*) AS n FROM admins'),
    getAdmin: db.prepare('SELECT * FROM admins WHERE username = ?'),
    insertAdmin: db.prepare('INSERT INTO admins (username, password_hash, totp_secret, totp_enabled, created_at) VALUES (?,?,?,?,?)'),
    setTotp: db.prepare('UPDATE admins SET totp_secret = ?, totp_enabled = 0 WHERE username = ?'),
    enableTotp: db.prepare('UPDATE admins SET totp_enabled = 1 WHERE username = ?'),
    insertRefresh: db.prepare('INSERT INTO refresh_tokens (id_hash, username, expires_at, revoked, created_at) VALUES (?,?,?,0,?)'),
    getRefresh: db.prepare('SELECT * FROM refresh_tokens WHERE id_hash = ?'),
    revokeRefresh: db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE id_hash = ?'),
    revokeAll: db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE username = ?'),
    setPassword: db.prepare('UPDATE admins SET password_hash = ? WHERE username = ?'),
    pruneRefresh: db.prepare('DELETE FROM refresh_tokens WHERE expires_at < ?'),
  };

  const issueSession = (username, res) => {
    const accessToken = signJWT({ sub: username, typ: 'access' }, config.jwtSecret, config.limits.jwtTtlSec);
    const { raw, hash } = newRefreshToken();
    const now = Date.now();
    q.insertRefresh.run(hash, username, now + config.limits.refreshTtlSec * 1000, now);
    q.pruneRefresh.run(now);
    const secure = config.env === 'production';
    res.setHeader('Set-Cookie', makeRefreshCookie(raw, config.limits.refreshTtlSec, secure));
    return accessToken;
  };

  // rate limit every auth route by IP (strict)
  r.use((req, res, next) => {
    const { ipOf } = req.app.get('ctx').services;
    const key = `auth:${ipOf(req)}`;
    const chk = rateAuth.check(key);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next();
  });

  // ── bootstrap: ONLY when zero admins exist ─────────────────────
  r.post('/bootstrap', express.json({ limit: '8kb' }), (req, res) => {
    if (Number(q.countAdmins.get().n) > 0) {
      // no raw IPs in the chain (audit.js contract) — action name carries context
      audit.record('system', 'auth.bootstrap-denied', '');
      res.status(403).json({ error: 'SETUP_LOCKED' });
      return;
    }
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || !/^[a-z0-9_.-]{3,32}$/i.test(username)) {
      res.status(400).json({ error: 'INVALID_FORMAT' });
      return;
    }
    let hash;
    try { hash = hashPassword(password, config.sessionPepper); }
    catch { res.status(400).json({ error: 'WEAK_PASSWORD' }); return; }
    // atomic pair: admin row + session + audit row commit together
    const token = db.tx(() => {
      q.insertAdmin.run(username, hash, null, 0, Date.now());
      const t = issueSession(username, res);
      audit.record(username, 'auth.bootstrap', username);
      return t;
    });
    res.json({ ok: true, token });
  });

  // ── login ───────────────────────────────────────────────────────
  // Thin adapter ON PURPOSE: the credentials flow (scrypt verify, totp
  // claim, fail bookkeeping) lives in runCredsFlow below. Rate limiting
  // is layered — router-level rateAuth (per-IP) above + the per-username
  // B3 throttle inside the flow. Keeping the routed handler free of
  // authorization-named calls also satisfies CodeQL js/missing-rate-limiting,
  // whose model only recognizes npm limiter packages (express-rate-limit,
  // express-brute, …) and cannot see an in-house limiter. Do not inline
  // runCredsFlow back into this handler — that re-triggers the false positive.
  r.post('/login', express.json({ limit: '8kb' }), (req, res) => {
    runCredsFlow(req, res);
  });

  function runCredsFlow(req, res) {
    const { username, password, totp } = req.body || {};
    const uname = typeof username === 'string' ? username : '';
    const nowL = Date.now();
    // B3 throttle check — BEFORE scrypt (cheap reject under sustained attack)
    if (uname) {
      if (loginFails.size >= 500) {
        for (const [k, rec] of loginFails) if (nowL - rec.start >= LOGIN_FAIL_WIN_MS) loginFails.delete(k);
      }
      const rec = loginFails.get(uname);
      if (rec && rec.n >= LOGIN_FAIL_MAX && nowL - rec.start < LOGIN_FAIL_WIN_MS) {
        res.setHeader('Retry-After', String(Math.ceil((rec.start + LOGIN_FAIL_WIN_MS - nowL) / 1000)));
        res.status(429).json({ error: 'RATE_LIMITED' });
        return;
      }
    }
    const admin = uname ? q.getAdmin.get(uname) : null;
    // constant-ish path: always run a verify (dummy hash if missing user)
    const stored = admin?.password_hash ||
      'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';
    const okPass = verifyPassword(String(password || ''), stored, config.sessionPepper);
    if (!admin || !okPass) {
      noteLoginFail(uname);
      audit.record(uname || 'unknown', 'auth.login-fail', '');
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    if (admin.totp_enabled) {
      // B1: single-use claim — a code replayed inside the same timestep
      // (stolen from a shoulder-surf / logs) is rejected exactly like a
      // wrong code; the client cannot tell replay detection apart.
      if (!totpClaim(admin.totp_secret, String(totp || ''), `login:${admin.username}`)) {
        noteLoginFail(uname);
        audit.record(admin.username, 'auth.login-totp-fail', '');
        res.status(401).json({ error: 'TOTP_REQUIRED' });
        return;
      }
    }
    loginFails.delete(uname); // authenticated — clear fail history
    // atomic pair: session row + audit row commit together
    const token = db.tx(() => {
      const t = issueSession(admin.username, res);
      audit.record(admin.username, 'auth.login', admin.username);
      return t;
    });
    res.json({ token, username: admin.username, totpEnabled: !!admin.totp_enabled, signSecret: deriveSignSecret(config.jwtSecret, token) });
  }

  // ── refresh (rotating) ─────────────────────────────────────────
  r.post('/refresh', (req, res) => {
    const raw = readCookie(req, REFRESH_COOKIE);
    if (!raw) { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
    const hash = sha256hex(raw);
    const row = q.getRefresh.get(hash);
    const now = Date.now();
    if (!row || row.expires_at <= now) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    if (row.revoked) {
      // B2: reuse of an already-rotated token = theft signal (OAuth-style
      // refresh-token reuse detection). Kill EVERY live session for this
      // account — the legitimate holder is forced to re-authenticate, the
      // attacker loses all footholds. Audit carries the username only
      // (audit.js contract: no raw IPs in the chain).
      q.revokeAll.run(row.username);
      audit.record(row.username, 'auth.refresh-reuse', row.username);
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    // rotate: revoke old, issue a FRESH cookie (docs contract: "Rotate the
    // refresh cookie"). Without the new Set-Cookie the session died after
    // ONE refresh (BUG-007).
    q.revokeRefresh.run(hash);
    const admin = q.getAdmin.get(row.username);
    if (!admin) { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
    // atomic pair: fresh session row + audit row commit together
    const nt = db.tx(() => {
      const t = newRefreshToken();
      q.insertRefresh.run(t.hash, admin.username, now + config.limits.refreshTtlSec * 1000, now);
      q.pruneRefresh.run(now);
      audit.record(admin.username, 'auth.refresh', admin.username);
      return t;
    });
    const secure = config.env === 'production';
    res.setHeader('Set-Cookie', makeRefreshCookie(nt.raw, config.limits.refreshTtlSec, secure));
    const nt2 = signJWT({ sub: admin.username, typ: 'access' }, config.jwtSecret, config.limits.jwtTtlSec);
    res.json({ token: nt2, signSecret: deriveSignSecret(config.jwtSecret, nt2) });
  });

  r.post('/logout', (req, res) => {
    const raw = readCookie(req, REFRESH_COOKIE);
    if (raw) q.revokeRefresh.run(sha256hex(raw));
    res.setHeader('Set-Cookie', makeRefreshCookie('', 0, false));
    res.json({ ok: true });
  });

  r.get('/me', requireJWT(config), (req, res) => {
    const admin = q.getAdmin.get(req.user.sub);
    if (!admin) { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
    res.json({ username: admin.username, totpEnabled: !!admin.totp_enabled });
  });

  // ── TOTP enrollment (real RFC6238 — verify before enabling) ────
  r.post('/totp/setup', requireJWT(config), express.json({ limit: '4kb' }), (req, res) => {
    const admin = q.getAdmin.get(req.user.sub);
    if (!admin) { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
    // re-enrolling while 2FA is ON must prove possession of the current
    // code — otherwise a stolen access token could silently downgrade
    // 2FA by resetting totp_enabled=0 (BUG-008)
    if (admin.totp_enabled) {
      const code = String(req.body?.code || '');
      if (!totpVerify(admin.totp_secret, code)) {
        audit.record(admin.username, 'totp.setup-denied', admin.username);
        res.status(401).json({ error: 'TOTP_INVALID' });
        return;
      }
    }
    const secret = totpSecret();
    db.tx(() => {
      q.setTotp.run(secret, admin.username);
      audit.record(admin.username, 'totp.setup', admin.username);
    });
    res.json({ secret, otpauth: totpOtpauth(admin.username, secret) });
  });

  r.post('/totp/enable', requireJWT(config), express.json({ limit: '4kb' }), (req, res) => {
    const admin = q.getAdmin.get(req.user.sub);
    if (!admin || !admin.totp_secret) { res.status(400).json({ error: 'INVALID_FORMAT' }); return; }
    if (!totpVerify(admin.totp_secret, String(req.body?.code || ''))) {
      res.status(401).json({ error: 'TOTP_INVALID' });
      return;
    }
    db.tx(() => {
      q.enableTotp.run(admin.username);
      audit.record(admin.username, 'totp.enable', admin.username);
    });
    res.json({ ok: true });
  });

  // ── password rotation (authenticated) ─────────────────────────
  // Wrong current → 401 (caller is already authenticated, no leak to
  // others). Weak next → 400 WEAK_PASSWORD. Success revokes EVERY refresh
  // session for the account: other devices must sign in again.
  r.post('/password', requireJWT(config), express.json({ limit: '4kb' }), (req, res) => {
    const admin = q.getAdmin.get(req.user.sub);
    if (!admin) { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
    const current = String(req.body?.current ?? '');
    const next = req.body?.next;
    if (!admin.password_hash || !verifyPassword(current, admin.password_hash, config.sessionPepper)) {
      audit.record(admin.username, 'auth.password-denied', admin.username);
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    // second factor when enabled: a stolen session + phished password must
    // not rotate the password — there is no recovery flow, so a silent
    // change is a permanent lockout for the real admin (BUG-012)
    if (admin.totp_enabled && !totpVerify(admin.totp_secret, String(req.body?.totp || ''))) {
      audit.record(admin.username, 'auth.password-totp-fail', admin.username);
      res.status(401).json({ error: 'TOTP_INVALID' });
      return;
    }
    let hash;
    try { hash = hashPassword(next, config.sessionPepper); }
    catch { res.status(400).json({ error: 'WEAK_PASSWORD' }); return; }
    db.tx(() => {
      q.setPassword.run(hash, admin.username);
      q.revokeAll.run(admin.username);
      audit.record(admin.username, 'auth.password-change', admin.username);
    });
    res.json({ ok: true });
  });

  return r;
}
