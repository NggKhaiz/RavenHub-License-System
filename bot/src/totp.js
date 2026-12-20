/**
 * RFC 6238 TOTP (HMAC-SHA1,30s step,6 digits) — zero-dep, used only so the
 * bot can log in when the admin account has2FA enabled. The secret never
 * leaves memory; only the6-digit code is sent to the login endpoint.
 */
import crypto from 'node:crypto';

/** RFC 4648 base32 decode (case-insensitive, padding optional). */
export function base32Decode(s) {
  const clean = String(s).toUpperCase().replace(/=+$/, '');
  const ALPH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = ALPH.indexOf(ch);
    if (idx === -1) throw new Error('[bot] totp secret contains non-base32 chars');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

/**
 * Generate the current TOTP code.
 * @param {string} secretBase32
 * @param {{now?: number, step?: number, digits?: number}} [opts]
 */
export function totp(secretBase32, { now = Date.now(), step = 30, digits = 6 } = {}) {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(now / 1000 / step);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = h[h.length - 1] & 0x0f;
  const bin =
    ((h[offset] & 0x7f) << 24) | (h[offset + 1] << 16) | (h[offset + 2] << 8) | h[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}
