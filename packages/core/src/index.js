/**
 * RavenHub core — public API.
 *
 * Pure crypto/protocol primitives shared by server, CLI and SDKs.
 * ZERO dependencies beyond node:crypto.
 */
export { RavenError, fail, codes } from './errors.js';
export { canonical, canonicalHash } from './canonical.js';
export { randBytes, randHex, uuid, timingEqual, timingEqualHex, assertBuf32, assertString } from './random.js';
export { seal, open, openText } from './aead.js';
export { hkdf } from './kdf.js';
export { generateEphemeral, CURVE } from './ecdh.js';
export {
  PURPOSES,
  domainMessage,
  generateSigningKeys,
  sign,
  signBuffer,
  verify,
  verifyBuffer,
  verifyOrThrow,
  keyFingerprint,
} from './ecdsa.js';
export { pack, unpack, verifyEnvelope, ENVELOPE_V } from './envelope.js';
export { signCRL, verifyCRL, keyHashOf, revokedIn, entriesDigest, CRL_PURPOSE } from './crl.js';
export { KEY_RE, generateKey, checksum, precheckKey, normalizeKey } from './keyfmt.js';
export { deriveHwid, deriveHwidFromRaw, shortHwid } from './hwid.js';

/** Protocol version — bump on ANY breaking wire change. */
export const PROTOCOL_VERSION = 1;
export const PROTOCOL_TAG = 'FF1';
