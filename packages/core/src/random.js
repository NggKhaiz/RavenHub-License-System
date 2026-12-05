/**
 * RavenHub core — secure random & constant-time helpers.
 */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fail, codes } from './errors.js';

/** @param {number} [n] @returns {Buffer} */
export const randBytes = (n = 32) => randomBytes(n);

/** Cryptographically secure uppercase-safe hex string. @param {number} bytes */
export const randHex = (bytes = 16) => randomBytes(bytes).toString('hex');

/** @returns {string} RFC4122 v4 token */
export const uuid = () => randomUUID();

/**
 * Constant-time string comparison (works for any utf8 strings; length leak
 * is accepted — lengths of our comparison targets are public).
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function timingEqual(a, b) {
  const ab = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ab.length !== bb.length) {
    // perform a dummy compare to keep rough timing profile
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}

/** Constant-time hex check, case-insensitive. */
export function timingEqualHex(a, b) {
  const ax = String(a).toLowerCase().replace(/[^0-9a-f]/g, '');
  const bx = String(b).toLowerCase().replace(/[^0-9a-f]/g, '');
  return timingEqual(ax, bx);
}

/** Validate arg types early — security code must fail loud on bad input. */
export function assertBuf32(key, label = 'key') {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    fail(codes.INVALID_ARGUMENT, `${label} must be a 32-byte Buffer`);
  }
  return key;
}

export function assertString(v, label, { min = 1, max = 4096 } = {}) {
  if (typeof v !== 'string' || v.length < min || v.length > max) {
    fail(codes.INVALID_ARGUMENT, `${label} must be a string (${min}..${max} chars)`);
  }
  return v;
}
