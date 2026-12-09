/**
 * Signed CRL (revocation list) — parity with server-go/internal/ffkey/crl.go.
 *
 * A revision is {seq, iat, entries:[{kh, reason, at}], sig}. The signature
 * covers the CANONICAL payload {seq, iat, entries:<digest>} where digest is
 * the sorted "kh:reason:at,…" join (ffecdsa.Canonical handles scalars only —
 * both sides pre-serialize the slice identically).
 *
 * Anti-rollback: seq is monotonic; clients MUST reject seq < highest seen.
 * The list never carries raw keys — only sha256(key)[:8] hex (public-cacheable).
 */
import crypto from 'node:crypto';
import { sign, verify } from './ecdsa.js';

/** Domain separation — parity: ffkey.PurposeCRL = "crl" → FF1|crl|<canonical> */
export const CRL_PURPOSE = 'crl';

const REASONS = new Set(['revoked', 'expired', 'compromised']);

function assertEntry(e, i) {
  if (!e || typeof e !== 'object') failEntry(i);
  if (typeof e.kh !== 'string' || !/^[0-9a-f]{16}$/.test(e.kh)) failEntry(i);
  if (typeof e.reason !== 'string' || !REASONS.has(e.reason)) failEntry(i);
  if (!Number.isInteger(e.at) || e.at < 0) failEntry(i);
}
function failEntry(i) {
  const err = new Error(`crl entry ${i} invalid`);
  err.code = 'INVALID_ARGUMENT';
  throw err;
}

/** KeyHashOf — sha256(full key) first 8 bytes, hex (16 chars). */
export function keyHashOf(key) {
  if (typeof key !== 'string' || key.length === 0) {
    const err = new Error('key required');
    err.code = 'INVALID_ARGUMENT';
    throw err;
  }
  return crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 16);
}

/** entriesDigest — deterministic string form for the canonical signer. */
export function entriesDigest(entries) {
  return entries.map((e) => `${e.kh}:${e.reason}:${e.at}`).join(',');
}

function sortEntries(entries) {
  if (!Array.isArray(entries)) {
    const err = new Error('entries must be an array');
    err.code = 'INVALID_ARGUMENT';
    throw err;
  }
  entries.forEach(assertEntry);
  return [...entries].sort((a, b) => (a.kh < b.kh ? -1 : a.kh > b.kh ? 1 : 0));
}

/**
 * Sign a CRL revision. Deterministic: same (seq, iat, entries) → same message.
 * @param {string|object} privateKey PEM | KeyObject
 * @param {{seq:number, iat:number, entries:Array}} rev
 * @returns {{seq:number, iat:number, entries:Array, sig:string}}
 */
export function signCRL(privateKey, { seq, iat, entries }) {
  if (!Number.isInteger(seq) || seq < 0) {
    const err = new Error('seq must be a non-negative integer');
    err.code = 'INVALID_ARGUMENT';
    throw err;
  }
  if (!Number.isInteger(iat) || iat < 0) {
    const err = new Error('iat must be a non-negative integer');
    err.code = 'INVALID_ARGUMENT';
    throw err;
  }
  const sorted = sortEntries(entries);
  const payload = { seq, iat, entries: entriesDigest(sorted) };
  const sig = sign(privateKey, CRL_PURPOSE, payload);
  return { seq, iat, entries: sorted, sig };
}

/**
 * Verify a revision: canonical (strictly ascending kh) + signature.
 * NEVER throws — false always means reject (parity Go VerifyCRL).
 */
export function verifyCRL(publicKey, rev) {
  try {
    if (!rev || typeof rev !== 'object') return false;
    if (typeof rev.sig !== 'string' || rev.sig.length === 0) return false;
    if (!Number.isInteger(rev.seq) || !Number.isInteger(rev.iat)) return false;
    if (!Array.isArray(rev.entries)) return false;
    for (let i = 1; i < rev.entries.length; i++) {
      // reject non-canonical (two valid encodings of the same logical list)
      if (!(rev.entries[i - 1].kh < rev.entries[i].kh)) return false;
    }
    for (let i = 0; i < rev.entries.length; i++) assertEntry(rev.entries[i], i);
    const payload = { seq: rev.seq, iat: rev.iat, entries: entriesDigest(rev.entries) };
    return verify(publicKey, CRL_PURPOSE, payload, rev.sig);
  } catch {
    return false;
  }
}

/** Is this key revoked in the list? (linear scan — CRLs are small by design) */
export function revokedIn(rev, key) {
  const h = keyHashOf(key);
  return Array.isArray(rev?.entries) && rev.entries.some((e) => e?.kh === h);
}
