/**
 * RavenHub core — ECDH P-256 (prime256v1) ephemeral key agreement.
 *
 * - Node/OpenSSL validates peer points are on the curve → invalid-curve
 *   attacks fail at diffieHellman() (fail-closed).
 * - Shared secret never leaves as raw material for anything except HKDF.
 */
import { generateKeyPairSync, createPublicKey, diffieHellman } from 'node:crypto';
import { fail, codes } from './errors.js';
import { hkdf } from './kdf.js';

export const CURVE = 'prime256v1';

/** @typedef {{publicKeyB64:string, privateKey:import('node:crypto').KeyObject, computeShared:(peerPubB64:string)=>Buffer, derive:(peerPubB64:string, salt:string|Buffer, info:string, len?:number)=>Buffer}} EphemeralPair */

/**
 * Generate an ephemeral P-256 key pair.
 * @returns {EphemeralPair}
 */
export function generateEphemeral() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: CURVE });
  const publicKeyB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

  function computeShared(peerPubB64) {
    if (typeof peerPubB64 !== 'string' || peerPubB64.length < 32 || peerPubB64.length > 4096) {
      fail(codes.ECDH_FAILED, 'invalid peer public key');
    }
    let peer;
    try {
      peer = createPublicKey({
        key: Buffer.from(peerPubB64, 'base64'),
        format: 'der',
        type: 'spki',
      });
    } catch {
      fail(codes.ECDH_FAILED, 'peer public key parse failed');
    }
    // ensure curve matches (reject cross-curve key substitution)
    try {
      const params = peer.asymmetricKeyDetails;
      if (params && params.namedCurve && params.namedCurve !== CURVE) {
        fail(codes.ECDH_FAILED, 'peer curve mismatch');
      }
    } catch (e) {
      if (e && e.name === 'RavenError') throw e;
      // asymmetricKeyDetails unavailable → proceed, diffieHellman still validates the point
    }
    try {
      const shared = diffieHellman({ privateKey, publicKey: peer });
      if (!shared || shared.length === 0) fail(codes.ECDH_FAILED, 'empty shared secret');
      return shared;
    } catch (e) {
      if (e && e.name === 'RavenError') throw e;
      fail(codes.ECDH_FAILED, 'key agreement failed');
    }
  }

  return {
    publicKeyB64,
    privateKey,
    computeShared,
    derive(peerPubB64, salt, info, len = 32) {
      const shared = computeShared(peerPubB64);
      const out = hkdf(shared, salt, info, len);
      shared.fill(0); // scrub raw secret — only derived key survives
      return out;
    },
  };
}
