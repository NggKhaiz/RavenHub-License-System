/**
 * P8.4 / C2 — FFENC2 bundle encryption (fail-closed).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { encryptBuffer, decryptBuffer, isEncrypted } from '../../server/src/services/enc.js';

const PASS = 'correct-horse-battery-staple';

describe('FFENC2 (enc.js)', () => {
  test('roundtrip — bytes identical after encrypt→decrypt', () => {
    const plain = Buffer.from(JSON.stringify({ v: 1, files: { db: 'x'.repeat(1000) } }));
    const env = encryptBuffer(plain, PASS);
    assert.ok(isEncrypted(env));
    assert.ok(env.length > plain.length);
    const back = decryptBuffer(env, PASS);
    assert.deepEqual(back, plain);
  });

  test('unique salt+nonce — two encryptions of same plaintext differ', () => {
    const plain = Buffer.from('same content');
    const a = encryptBuffer(plain, PASS);
    const b = encryptBuffer(plain, PASS);
    assert.notEqual(a.toString('base64'), b.toString('base64'));
    assert.deepEqual(decryptBuffer(a, PASS), decryptBuffer(b, PASS));
  });

  test('wrong passphrase → throw (fail-closed)', () => {
    const env = encryptBuffer(Buffer.from('secret bundle'), PASS);
    assert.throws(() => decryptBuffer(env, 'wrong-passphrase-x'), /unable to authenticate|auth/i);
  });

  test('flipped ciphertext byte → throw', () => {
    const env = encryptBuffer(Buffer.from('ABCDEFGH-IJKLMNOP'), PASS);
    const bad = Buffer.from(env);
    // flip a byte in the middle (ciphertext region)
    const idx = Math.floor(bad.length / 2);
    bad[idx] ^= 0xff;
    assert.throws(() => decryptBuffer(bad, PASS));
  });

  test('truncated file → ENC_TRUNCATED', () => {
    const env = encryptBuffer(Buffer.from('hello world'), PASS);
    assert.throws(() => decryptBuffer(env.subarray(0, 10), PASS), /ENC_TRUNCATED/);
  });

  test('bad magic → ENC_BAD_MAGIC', () => {
    const env = encryptBuffer(Buffer.from('hello'), PASS);
    const bad = Buffer.from(env);
    bad[0] ^= 0x01;
    assert.throws(() => decryptBuffer(bad, PASS), /ENC_BAD_MAGIC|unable/i);
  });

  test('weak passphrase rejected at encrypt time', () => {
    assert.throws(() => encryptBuffer(Buffer.from('x'), 'short'), /ENC_PASSPHRASE_WEAK/);
    assert.throws(() => encryptBuffer(Buffer.from('x'), ''), /ENC_PASSPHRASE_WEAK/);
  });

  test('isEncrypted only trusts magic prefix', () => {
    assert.ok(isEncrypted(encryptBuffer(Buffer.from('x'), PASS)));
    assert.ok(!isEncrypted(Buffer.from('plain json')));
    assert.ok(!isEncrypted('not a buffer'));
  });
});
