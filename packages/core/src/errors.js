/**
 * RavenHub core — typed errors (fail-closed everywhere).
 * Error codes are part of the public protocol surface — never rename silently.
 */

/** @type {Record<string,string>} */
export const codes = Object.freeze({
  INVALID_FORMAT: 'INVALID_FORMAT',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  UNSUPPORTED_TYPE: 'UNSUPPORTED_TYPE',
  AEAD_AUTH_FAILED: 'AEAD_AUTH_FAILED',
  INVALID_SIGNATURE: 'INVALID_SIGNATURE',
  KEY_MISMATCH: 'KEY_MISMATCH',
  PURPOSE_MISMATCH: 'PURPOSE_MISMATCH',
  ENVELOPE_VERSION: 'ENVELOPE_VERSION',
  KID_MISMATCH: 'KID_MISMATCH',
  ECDH_FAILED: 'ECDH_FAILED',
  HMAC_CHECK_FAILED: 'HMAC_CHECK_FAILED',
});

export class RavenError extends Error {
  /**
   * @param {string} code machine-readable code
   * @param {string} [message] human-readable, must not leak secrets
   */
  constructor(code, message) {
    super(message || code);
    this.name = 'RavenError';
    this.code = code;
  }
}

/** @param {string} code @param {string} [message] @returns {never} */
export function fail(code, message) {
  throw new RavenError(code, message);
}
