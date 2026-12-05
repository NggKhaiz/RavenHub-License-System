/**
 * RavenHub core — AES-256-GCM authenticated encryption with AAD binding.
 *
 * Format (wire): { v, iv, ct, tag } — all base64. 12-byte IV, 16-byte tag.
 * AAD is MANDATORY: it binds ciphertext to its context (nonce, appId,
 * direction) so a ciphertext cannot be replayed inside another context.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { fail, codes, RavenError } from './errors.js';
import { assertBuf32 } from './random.js';

const IV_LEN = 12;
const TAG_LEN = 16;
const ALGO = 'aes-256-gcm';

/**
 * @param {Buffer} key 32 bytes
 * @param {string|Buffer} plaintext
 * @param {string|Buffer} aad additional authenticated data (required)
 * @returns {{v:number, iv:string, ct:string, tag:string}}
 */
export function seal(key, plaintext, aad) {
  assertBuf32(key, 'aead key');
  if (aad === undefined || aad === null || aad === '') {
    fail(codes.INVALID_ARGUMENT, 'aad is required');
  }
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, key, iv, { authTagLength: TAG_LEN });
  cipher.setAAD(Buffer.isBuffer(aad) ? aad : Buffer.from(String(aad), 'utf8'));
  const pt = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  return {
    v: 1,
    iv: iv.toString('base64'),
    ct: ct.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

/**
 * @param {Buffer} key 32 bytes
 * @param {{iv:string, ct:string, tag:string}} box
 * @param {string|Buffer} aad must match the sealing aad exactly
 * @returns {Buffer} plaintext
 * @throws {RavenError} AEAD_AUTH_FAILED on any tamper/wrong-key/wrong-aad
 */
export function open(key, box, aad) {
  assertBuf32(key, 'aead key');
  if (!box || typeof box !== 'object') fail(codes.INVALID_FORMAT, 'invalid ciphertext object');
  if (aad === undefined || aad === null || aad === '') {
    fail(codes.INVALID_ARGUMENT, 'aad is required');
  }
  try {
    const iv = Buffer.from(box.iv, 'base64');
    const ct = Buffer.from(box.ct, 'base64');
    const tag = Buffer.from(box.tag, 'base64');
    if (iv.length !== IV_LEN || tag.length !== TAG_LEN) {
      fail(codes.INVALID_FORMAT, 'invalid iv/tag length');
    }
    const decipher = createDecipheriv(ALGO, key, iv, { authTagLength: TAG_LEN });
    decipher.setAAD(Buffer.isBuffer(aad) ? aad : Buffer.from(String(aad), 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch (e) {
    if (e instanceof RavenError) throw e;
    // never leak openssl details — single generic code, fail closed
    fail(codes.AEAD_AUTH_FAILED, 'authentication failed');
  }
}

/** Convenience: open → utf8 string. */
export function openText(key, box, aad) {
  return open(key, box, aad).toString('utf8');
}
