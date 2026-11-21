/**
 * RavenHub core — HWID derivation.
 *
 * Design rules:
 * - Only HMAC(salt_app, canonical(components)) ever leaves the device →
 *   raw hardware identifiers are NEVER transmitted (privacy).
 * - Per-app salt → HWIDs are unlinkable across apps (no tracking across products).
 * - Collection of raw components is the SDK's job (platform-specific);
 *   this module only normalizes + hashes deterministically.
 */
import { createHmac } from 'node:crypto';
import { fail, codes } from './errors.js';
import { canonical } from './canonical.js';

/**
 * @param {Record<string, string|number|boolean>} components
 *   e.g. { cpu:'…', disk:'…', mac:'…', host:'…', arch:'x64' }
 * @param {Buffer|string} salt per-app HWID salt
 * @returns {string} 64-hex HWID
 */
export function deriveHwid(components, salt) {
  if (!components || typeof components !== 'object' || Array.isArray(components)) {
    fail(codes.INVALID_ARGUMENT, 'components must be an object');
  }
  if (!Buffer.isBuffer(salt) && typeof salt !== 'string') {
    fail(codes.INVALID_ARGUMENT, 'salt required');
  }
  const keys = Object.keys(components);
  if (keys.length === 0 || keys.length > 16) fail(codes.INVALID_ARGUMENT, 'invalid component count');
  for (const k of keys) {
    const v = components[k];
    const t = typeof v;
    if (v === null || (t !== 'string' && t !== 'number' && t !== 'boolean')) {
      fail(codes.INVALID_ARGUMENT, `component ${k} has invalid type`);
    }
    if (t === 'string' && v.length > 512) fail(codes.INVALID_ARGUMENT, `component ${k} too long`);
  }
  // canonical() sorts keys → order-independent; add domain prefix
  const material = `FF1|hwid|${canonical(components)}`;
  return createHmac('sha256', salt).update(material).digest('hex');
}

/**
 * For sandboxed environments (Lua bridge): derive HWID from a single
 * opaque raw string provided by the bridge/loader.
 */
export function deriveHwidFromRaw(raw, salt) {
  if (typeof raw !== 'string' || raw.length < 4 || raw.length > 1024) {
    fail(codes.INVALID_ARGUMENT, 'invalid raw hwid material');
  }
  return createHmac('sha256', salt).update(`FF1|hwid-raw|${raw}`).digest('hex');
}

/** Truncated display form (logs/UI): a1b2c3d4…9f0e */
export function shortHwid(hw) {
  if (typeof hw !== 'string' || hw.length !== 64) return '????????';
  return `${hw.slice(0, 8)}…${hw.slice(-4)}`;
}
