/**
 * RavenHub core — HKDF-SHA256 (RFC 5869) via Node's built-in hkdfSync.
 * Used to derive directional session keys from an ECDH shared secret.
 */
import { hkdfSync, createHmac } from 'node:crypto';
import { fail, codes } from './errors.js';

/**
 * @param {Buffer} ikm input keying material (ECDH shared secret)
 * @param {Buffer|string} salt
 * @param {Buffer|string} info context label — ALWAYS domain-separate uses
 * @param {number} [len] output length in bytes (default 32)
 * @returns {Buffer}
 */
export function hkdf(ikm, salt, info, len = 32) {
  if (!Buffer.isBuffer(ikm) || ikm.length === 0) {
    fail(codes.INVALID_ARGUMENT, 'ikm must be a non-empty Buffer');
  }
  if (!Number.isInteger(len) || len < 1 || len > 255 * 32) {
    fail(codes.INVALID_ARGUMENT, 'invalid hkdf length');
  }
  const s = salt === undefined || salt === null ? Buffer.alloc(0) : Buffer.isBuffer(salt) ? salt : Buffer.from(String(salt), 'utf8');
  const i = Buffer.isBuffer(info) ? info : Buffer.from(String(info), 'utf8');
  return Buffer.from(hkdfSync('sha256', ikm, s, i, len));
}

/**
 * Manual extract+expand — used ONLY by unit tests to cross-validate
 * the builtin hkdfSync output (test-only, kept out of runtime paths).
 */
export function hkdfManual(ikm, salt, info, len = 32) {
  const s = salt === undefined || salt === null || salt === '' ? Buffer.alloc(32) : Buffer.isBuffer(salt) ? salt : Buffer.from(String(salt), 'utf8');
  const i = Buffer.isBuffer(info) ? info : Buffer.from(String(info), 'utf8');
  const prk = createHmac('sha256', s.length ? s : Buffer.alloc(32)).update(ikm).digest();
  const blocks = [];
  let t = Buffer.alloc(0);
  let prev = Buffer.alloc(0);
  for (let n = 1; Buffer.concat(blocks).length < len; n++) {
    t = createHmac('sha256', prk)
      .update(Buffer.concat([prev, i, Buffer.from([n])]))
      .digest();
    blocks.push(t);
    prev = t;
  }
  return Buffer.concat(blocks).subarray(0, len);
}
