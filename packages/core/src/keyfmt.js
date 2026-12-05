/**
 * RavenHub core — license key format v1.
 *
 *   KEY := PREFIX '-' BODY16 '-' CHK8
 *   PREFIX  [A-Z][A-Z0-9_-]{0,31}   brand prefix (uppercase)
 *   BODY16  [0-9A-F]{16}            64 bits random
 *   CHK8    [0-9A-F]{8}             HMAC-SHA256(salt, "FF1|keycheck|PREFIX|BODY16")[:8]
 *
 * The checksum enables an OFFLINE zero-network precheck on the client
 * (rejects garbage/brute-force candidates before any traffic) and a fast
 * reject on the server before DB lookups. It is an integrity filter, NOT
 * authentication — real trust = server record + ECDSA-signed response.
 */
import { createHmac } from 'node:crypto';
import { fail, codes } from './errors.js';
import { randHex, timingEqual } from './random.js';

export const KEY_RE = /^([A-Z][A-Z0-9_-]{0,31})-([0-9A-F]{16})-([0-9A-F]{8})$/;
/** v2: CHK16 — 128-bit offline integrity filter (stricter brute-force reject). */
export const KEY_RE_V2 = /^([A-Z][A-Z0-9_-]{0,31})-([0-9A-F]{16})-([0-9A-F]{16})$/;

/**
 * @param {string} prefix @param {string} body @param {Buffer|string} salt
 * @param {1|2} version v1 = CHK8 domain FF1|keycheck · v2 = CHK16 domain FF1|keycheck2
 */
export function checksum(prefix, body, salt, version = 1) {
  if (!Buffer.isBuffer(salt) && typeof salt !== 'string') {
    fail(codes.INVALID_ARGUMENT, 'check salt required');
  }
  const domain = version === 2 ? `FF1|keycheck2|${prefix}|${body}` : `FF1|keycheck|${prefix}|${body}`;
  const len = version === 2 ? 16 : 8;
  return createHmac('sha256', salt)
    .update(domain)
    .digest('hex')
    .slice(0, len)
    .toUpperCase();
}

/**
 * @param {{prefix?:string, salt:Buffer|string}} opts
 * @returns {{key:string, prefix:string, body:string, chk:string}}
 */
export function generateKey({ prefix = 'RAVEN', salt, version = 1 } = {}) {
  const p = String(prefix).toUpperCase();
  if (!new RegExp(/^([A-Z][A-Z0-9_-]{0,31})$/).test(p)) {
    fail(codes.INVALID_FORMAT, 'invalid key prefix');
  }
  if (version !== 1 && version !== 2) fail(codes.INVALID_ARGUMENT, 'key version must be 1 or 2');
  const body = randHex(8).toUpperCase();
  const chk = checksum(p, body, salt, version);
  return { key: `${p}-${body}-${chk}`, prefix: p, body, chk, version };
}

/**
 * Offline structural + HMAC precheck.
 * @param {string} key
 * @param {Buffer|string} salt app check salt (embedded in protected artifact)
 * @returns {{ok:true, prefix:string, body:string}|{ok:false, reason:string}}
 */
export function precheckKey(key, salt) {
  if (typeof key !== 'string') return { ok: false, reason: 'INVALID_FORMAT' };
  const k = key.trim().toUpperCase();
  const m1 = KEY_RE.exec(k);
  const m2 = m1 ? null : KEY_RE_V2.exec(k);
  const m = m1 || m2;
  if (!m) return { ok: false, reason: 'INVALID_FORMAT' };
  const [, prefix, body, chk] = m;
  const version = m2 ? 2 : 1;
  const expect = checksum(prefix, body, salt, version);
  if (!timingEqual(expect, chk)) return { ok: false, reason: 'HMAC_CHECK_FAILED' };
  return { ok: true, prefix, body, version };
}

/** Normalized full key string (trim + uppercase) or fail. */
export function normalizeKey(key) {
  if (typeof key !== 'string') fail(codes.INVALID_FORMAT, 'key must be a string');
  const k = key.trim().toUpperCase();
  if (!KEY_RE.test(k) && !KEY_RE_V2.test(k)) fail(codes.INVALID_FORMAT, 'key format invalid');
  return k;
}
