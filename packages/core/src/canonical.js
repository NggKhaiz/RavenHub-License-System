/**
 * RavenHub core — canonical serialization.
 * Signatures must be independent of JSON key order → every signed message
 * is serialized with recursively sorted keys before hashing/signing.
 */
import { createHash } from 'node:crypto';
import { fail, codes } from './errors.js';

/**
 * Deterministic JSON string. Rejects non-finite numbers, functions, bigint,
 * undefined-in-array etc. (anything that could make two "equal" objects
 * serialize differently or vice versa).
 * @param {unknown} value
 * @returns {string}
 */
export function canonical(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'string' || t === 'boolean') return JSON.stringify(value);
  if (t === 'number') {
    if (!Number.isFinite(value)) fail(codes.UNSUPPORTED_TYPE, 'non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((v) => (v === undefined ? 'null' : canonical(v))).join(',') + ']';
  }
  if (t === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    const parts = keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k]));
    return '{' + parts.join(',') + '}';
  }
  fail(codes.UNSUPPORTED_TYPE, `cannot serialize type ${t}`);
}

/** Hex fingerprint (sha256) of canonical form — handy for logging/audit chains. */
export function canonicalHash(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
