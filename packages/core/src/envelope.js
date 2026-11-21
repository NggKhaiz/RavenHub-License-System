/**
 * RavenHub core — signed envelope v1.
 *
 * Wire object:
 *   { v: 1, kid, p: purpose, d: <canonical-json payload>, s: base64sig }
 *
 * Signature covers: "FF1|env|<purpose>|<kid>|<canonical payload>"
 * → bound to purpose AND key id: an envelope cannot be replayed under a
 *   different purpose or accepted under a different key.
 */
import { fail, codes } from './errors.js';
import { canonical } from './canonical.js';
import { signBuffer, verifyBuffer, PURPOSES } from './ecdsa.js';

export const ENVELOPE_V = 1;

/** @param {string} purpose @param {string} kid @param {string} d canonical payload */
function envelopeMessage(purpose, kid, d) {
  return Buffer.from(`FF1|env|${purpose}|${kid}|${d}`, 'utf8');
}

/**
 * @param {import('node:crypto').KeyObject|string} privateKey PEM or KeyObject
 * @param {string} purpose one of PURPOSES.*
 * @param {object} payload
 * @param {string} kid signer key fingerprint (from keyFingerprint())
 * @returns {{v:number, kid:string, p:string, d:string, s:string}}
 */
export function pack(privateKey, purpose, payload, kid) {
  if (!purpose || typeof purpose !== 'string') fail(codes.INVALID_ARGUMENT, 'purpose required');
  if (!kid || typeof kid !== 'string' || kid.length > 64) fail(codes.INVALID_ARGUMENT, 'kid required');
  const d = canonical(payload);
  const s = signBuffer(privateKey, envelopeMessage(purpose, kid, d));
  return { v: ENVELOPE_V, kid, p: purpose, d, s };
}

/**
 * Verify + parse an envelope. Throws RavenError (fail-closed) on any mismatch.
 * @param {import('node:crypto').KeyObject|string} publicKey
 * @param {{v:number,kid:string,p:string,d:string,s:string}} env
 * @param {{purpose?:string, kid?:string}} [expect] required purpose and/or kid
 * @returns {object} parsed payload
 */
export function unpack(publicKey, env, { purpose, kid } = {}) {
  if (!env || typeof env !== 'object') fail(codes.INVALID_FORMAT, 'invalid envelope');
  if (env.v !== ENVELOPE_V) fail(codes.ENVELOPE_VERSION, 'unsupported envelope version');
  if (purpose && env.p !== purpose) fail(codes.PURPOSE_MISMATCH, 'purpose mismatch');
  if (kid && env.kid !== kid) fail(codes.KID_MISMATCH, 'kid mismatch');
  if (typeof env.p !== 'string' || typeof env.kid !== 'string' || typeof env.d !== 'string' || typeof env.s !== 'string') {
    fail(codes.INVALID_FORMAT, 'malformed envelope');
  }
  if (!verifyBuffer(publicKey, envelopeMessage(env.p, env.kid, env.d), env.s)) {
    fail(codes.INVALID_SIGNATURE, 'envelope signature invalid');
  }
  try {
    return JSON.parse(env.d);
  } catch {
    fail(codes.INVALID_FORMAT, 'payload not JSON');
  }
}

/** Non-throwing verify (for hot paths that map to boolean policy). */
export function verifyEnvelope(publicKey, env, expect = {}) {
  try {
    unpack(publicKey, env, expect);
    return true;
  } catch {
    return false;
  }
}

export { PURPOSES };
