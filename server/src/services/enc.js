/**
 * P8.4 / C2 — FFENC2: passphrase-encrypted backup bundles for cloud (DAV).
 *
 * Format (all base64 std, single line header):
 *   FFENC2 | salt(16) | nonce(12) | ciphertext | tag(16)
 *
 * key = scrypt(passphrase, salt, N=2^15, r=8, p=1, dkLen=32)
 * AAD  = "FFENC2|v1"  — header is authenticated; any format tamper fails.
 *
 * Fail-closed: wrong passphrase / flipped byte / truncated file → throw,
 * caller NEVER proceeds with partial plaintext (parity with restore).
 */
import crypto from 'node:crypto';

const MAGIC = 'FFENC2';
const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 32 };
const SALT_LEN = 16;
const NONCE_LEN = 12;
const TAG_LEN = 16;
// Render free CPU budget: scrypt N=2^15 ≈ 100ms — acceptable for backup jobs.
const MAX_PLAIN = 220 * 1024 * 1024; // above MAX_DB_RAW + gzip headroom

function deriveKey(passphrase, salt) {
  if (typeof passphrase !== 'string' || passphrase.length < 8) {
    throw new Error('ENC_PASSPHRASE_WEAK');
  }
  return crypto.scryptSync(Buffer.from(passphrase, 'utf8'), salt, SCRYPT.keylen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p,
    maxmem: 256 * 1024 * 1024,
  });
}

/** encryptBuffer — plaintext → FFENC2 envelope. */
export function encryptBuffer(plain, passphrase) {
  if (!Buffer.isBuffer(plain)) plain = Buffer.from(plain);
  if (plain.length > MAX_PLAIN) throw new Error('ENC_TOO_LARGE');
  const salt = crypto.randomBytes(SALT_LEN);
  const nonce = crypto.randomBytes(NONCE_LEN);
  const key = deriveKey(passphrase, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('FFENC2|v1', 'utf8'));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  key.fill(0);
  return Buffer.concat([
    Buffer.from(`${MAGIC}|`, 'utf8'),
    salt, nonce, ct, tag,
  ]);
}

/** decryptBuffer — FFENC2 → plaintext. ANY anomaly throws (fail-closed). */
export function decryptBuffer(env, passphrase) {
  if (!Buffer.isBuffer(env)) env = Buffer.from(env);
  const header = Buffer.from(`${MAGIC}|`, 'utf8');
  if (env.length < header.length + SALT_LEN + NONCE_LEN + TAG_LEN) {
    throw new Error('ENC_TRUNCATED');
  }
  if (!env.subarray(0, header.length).equals(header)) {
    throw new Error('ENC_BAD_MAGIC');
  }
  let off = header.length;
  const salt = env.subarray(off, off + SALT_LEN); off += SALT_LEN;
  const nonce = env.subarray(off, off + NONCE_LEN); off += NONCE_LEN;
  const tag = env.subarray(env.length - TAG_LEN);
  const ct = env.subarray(off, env.length - TAG_LEN);
  const key = deriveKey(passphrase, salt);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(Buffer.from('FFENC2|v1', 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]); // throws on tamper
  } finally {
    key.fill(0);
  }
}

/** isEncrypted — magic sniff (never trusts content beyond the header). */
export function isEncrypted(buf) {
  return Buffer.isBuffer(buf) && buf.subarray(0, 7).equals(Buffer.from(`${MAGIC}|`, 'utf8'));
}
