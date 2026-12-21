/**
 * FoxForge auth primitives — zero external deps:
 *  - scrypt password hashing (N=16384,r=8,p=1, per-password salt)
 *  - JWT HS256 (short TTL) with alg pinned (rejects none/RS256 confusion)
 *  - rotating opaque refresh tokens (stored hashed)
 *  - TOTP RFC 6238 (SHA1, 30s, ±1 window) + base32
 */
import crypto from 'node:crypto';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password, pepper = '') {
  if (typeof password !== 'string' || password.length < 10) {
    const e = new Error('password too short'); e.code = 'WEAK_PASSWORD'; throw e;
  }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password + pepper, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored, pepper = '') {
  try {
    const [alg, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expect = Buffer.from(hashB64, 'base64');
    const got = crypto.scryptSync(String(password) + pepper, salt, expect.length, { N: +N, r: +r, p: +p });
    return crypto.timingSafeEqual(got, expect);
  } catch {
    return false;
  }
}

// ── JWT HS256 ─────────────────────────────────────────────────────
const b64u = (buf) => Buffer.from(buf).toString('base64url');

export function signJWT(payload, secret, ttlSec) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now, exp: now + ttlSec };
  const head = b64u(JSON.stringify(header));
  const data = b64u(JSON.stringify(body));
  const sig = crypto.createHmac('sha256', secret).update(`${head}.${data}`).digest('base64url');
  return `${head}.${data}.${sig}`;
}

/** Returns payload or null — fail-closed (never throws). Alg pinned to HS256. */
export function verifyJWT(token, secret) {
  try {
    if (typeof token !== 'string' || token.length > 8192) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [h, d, s] = parts;
    const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    if (header.alg !== 'HS256' || header.typ !== 'JWT') return null; // rejects alg=none & confusion
    const expect = crypto.createHmac('sha256', secret).update(`${h}.${d}`).digest();
    const got = Buffer.from(s, 'base64url');
    if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return null;
    const payload = JSON.parse(Buffer.from(d, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    // RFC 7519: now MUST be strictly before exp (exp == now → expired)
    if (typeof payload.exp !== 'number' || payload.exp <= now) return null;
    if (typeof payload.sub !== 'string') return null;
    return payload;
  } catch {
    return null;
  }
}

// ── Refresh tokens (opaque, stored as sha256) ────────────────────
export function newRefreshToken() {
  const raw = crypto.randomBytes(32).toString('base64url');
  return { raw, hash: sha256hex(raw) };
}
export const sha256hex = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ── TOTP RFC 6238 ────────────────────────────────────────────────
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const s = String(str).toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error('bad base32');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

export function totpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

export function totpNow(secret, timeStep = 30, t = Date.now()) {
  const counter = Math.floor(t / 1000 / timeStep);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const off = mac[mac.length - 1] & 0xf;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

/** Verify with ±1 window. Constant-time comparison per candidate. Fail-closed. */
export function totpVerify(secret, code, { window = 1, timeStep = 30 } = {}) {
  return totpMatchCounter(secret, code, { window, timeStep }) !== null;
}

/** Internal: return the matched timestep counter (or null). No early exit. */
function totpMatchCounter(secret, code, { window = 1, timeStep = 30 } = {}) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  try {
    const t = Date.now();
    let matched = null;
    for (let w = -window; w <= window; w++) {
      const at = t + w * timeStep * 1000;
      const expect = totpNow(secret, timeStep, at);
      const a = Buffer.from(expect), b = Buffer.from(code);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        matched = Math.floor(at / 1000 / timeStep); // no early exit
      }
    }
    return matched;
  } catch {
    return null; // corrupt/invalid secret → never throw a 500 at login
  }
}

// ── PLAN-MAX-HARDEN B1: TOTP replay protection (login surface) ──
// One code = one successful LOGIN per tag per timestep. In-memory claim
// map (single-admin process; restart clears — window is only ±30s anyway).
// Authenticated step-up actions (setup/enable/password) keep plain
// totpVerify: they already require a live JWT, and strict single-use there
// would break legitimate same-window sequences for marginal gain.
const totpClaims = new Map(); // `${tag}:${counter}` → expiresAt ms

export function totpClaim(secret, code, tag, { window = 1, timeStep = 30 } = {}) {
  const matched = totpMatchCounter(secret, code, { window, timeStep });
  if (matched === null) return false;
  const now = Date.now();
  if (totpClaims.size > 512) {
    for (const [k, exp] of totpClaims) if (exp <= now) totpClaims.delete(k);
  }
  const key = `${tag}:${matched}`;
  if (totpClaims.has(key)) return false; // replayed code — consumed already
  totpClaims.set(key, now + (window + 1.5) * timeStep * 1000);
  return true;
}

/** otpauth:// provisioning URI */
export function totpOtpauth(username, secret, issuer = 'FoxForge') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(username)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
