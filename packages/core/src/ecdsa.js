/**
 * RavenHub core — ECDSA P-256 signatures with mandatory domain separation.
 *
 * Every signed message is:  "FF1|<purpose>|<canonical-json>"
 * Signatures for one purpose are cryptographically useless for another
 * (prevents cross-protocol replay between e.g. license responses and node sync frames).
 */
import { sign as cryptoSign, verify as cryptoVerify, generateKeyPairSync, createPrivateKey, createPublicKey, createHash } from 'node:crypto';
import { fail, codes } from './errors.js';
import { canonical } from './canonical.js';

export const PURPOSES = Object.freeze({
  LICENSE_RES: 'license-res',     // server → client: validated license payload
  HANDSHAKE_AUTH: 'handshake-auth', // server: ephemeral transcript auth (anti key-substitution)
  KEY_ISSUE: 'key-issue',         // internal: signed key records
  NODE_FRAME: 'node-frame',       // federation frames central ↔ node
  BUILD_JOB: 'build-job',         // build queue job results
  PERMIT: 'permit',               // compiler permit
  AUDIT: 'audit',                 // audit chain entries
  CRL: 'crl',                     // signed revocation list (parity ffkey.PurposeCRL)
});

export const SIG_ALGO = 'ec';
export const SIG_CURVE = 'prime256v1';

/** @param {string} purpose @param {object} payload @returns {Buffer} */
export function domainMessage(purpose, payload) {
  if (typeof purpose !== 'string' || !purpose) fail(codes.INVALID_ARGUMENT, 'purpose required');
  return Buffer.from(`FF1|${purpose}|${canonical(payload)}`, 'utf8');
}

/** Generate a P-256 keypair (PEM strings). */
export function generateSigningKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: SIG_CURVE });
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

/** Normalize key input (PEM string | DER b64 | KeyObject) → KeyObject. */
function toPrivateKey(key) {
  if (key && typeof key === 'object' && key.type === 'private') return key;
  try {
    return createPrivateKey({ key: String(key), format: 'pem' });
  } catch {
    fail(codes.INVALID_ARGUMENT, 'invalid private key');
  }
}
function toPublicKey(key) {
  if (key && typeof key === 'object' && key.type === 'public') return key;
  try {
    return createPublicKey({ key: String(key), format: 'pem' });
  } catch {
    fail(codes.INVALID_ARGUMENT, 'invalid public key');
  }
}

/**
 * @param {import('node:crypto').KeyObject|string} privateKey PEM or KeyObject
 * @param {Buffer} msg raw message bytes (already domain-separated by caller)
 * @returns {string} base64 signature
 */
export function signBuffer(privateKey, msg) {
  return cryptoSign('sha256', msg, toPrivateKey(privateKey)).toString('base64');
}

/**
 * Verify a raw buffer signature. Returns boolean, never throws.
 * @returns {boolean}
 */
export function verifyBuffer(publicKey, msg, signatureB64) {
  try {
    if (typeof signatureB64 !== 'string' || signatureB64.length === 0) return false;
    return cryptoVerify('sha256', msg, toPublicKey(publicKey), Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

/**
 * @param {import('node:crypto').KeyObject|string} privateKey PEM or KeyObject
 * @param {string} purpose one of PURPOSES.*
 * @param {object} payload
 * @returns {string} base64 signature
 */
export function sign(privateKey, purpose, payload) {
  return signBuffer(privateKey, domainMessage(purpose, payload));
}

/**
 * Verify signature. Returns true/false — NEVER throws on bad sigs
 * (callers decide policy; false must always mean "reject").
 * @returns {boolean}
 */
export function verify(publicKey, purpose, payload, signatureB64) {
  try {
    if (typeof signatureB64 !== 'string' || signatureB64.length === 0) return false;
    const msg = domainMessage(purpose, payload);
    return cryptoVerify('sha256', msg, toPublicKey(publicKey), Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

/** Strict variant: throws RavenError on failure (server-side fail-closed paths). */
export function verifyOrThrow(publicKey, purpose, payload, signatureB64) {
  if (!verify(publicKey, purpose, payload, signatureB64)) {
    fail(codes.INVALID_SIGNATURE, 'signature verification failed');
  }
  return true;
}

/** SHA-256 fingerprint (first 16 hex chars) of a public key PEM — safe to log, use as kid. */
export function keyFingerprint(publicKey) {
  const der = toPublicKey(publicKey).export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex').slice(0, 16);
}
