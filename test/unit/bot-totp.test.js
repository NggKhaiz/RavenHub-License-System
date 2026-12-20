/**
 * RFC 6238 TOTP — the bot only generates codes for its own login, but a
 * wrong generator = locked-out admin, so pin it to published vectors.
 * RFC 6238 Appendix B (SHA1, secret ASCII "12345678901234567890"):
 *   T=59 →8-digit OTP94287082 → our6-digit output =287082
 *   T=1111111109 →8-digit07081804 → six =081804
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { totp, base32Decode } from '../../bot/src/totp.js';

// RFC test secret: base32 of ASCII "12345678901234567890"
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('base32Decode', () => {
  test('RFC vectors + case/padding tolerance', () => {
    assert.deepEqual([...base32Decode('NU======')], [0x6d]); // 'm'
    assert.deepEqual([...base32Decode('nu')], [0x6d]);
    assert.deepEqual([...base32Decode('MY======')], [0x66]); // 'f'
    // "Hello!" + de ad be ef as RAW bytes (Buffer.from(string) would utf8-encode them)
    assert.deepEqual(
      [...base32Decode('JBSWY3DPEHPK3PXP')],
      [72, 101, 108, 108, 111, 33, 0xde, 0xad, 0xbe, 0xef],
    );
  });

  test('invalid chars rejected', () => {
    assert.throws(() => base32Decode('AB1CD'), /non-base32/);
  });
});

describe('totp RFC6238 vectors', () => {
  test('T=59 →287082 (6-digit of RFC8-digit94287082)', () => {
    assert.equal(totp(SECRET, { now: 59_000 }), '287082');
  });

  test('T=1111111109 →081804 (6-digit of RFC8-digit07081804)', () => {
    assert.equal(totp(SECRET, { now: 1_111_111_109_000 }), '081804');
  });

  test('deterministic within a step, changes across boundary', () => {
    const a = totp(SECRET, { now: 1_700_000_000_000 });
    const b = totp(SECRET, { now: 1_700_000_005_000 });
    assert.equal(a, b, 'same30s window → same code');
    assert.equal(a.length, 6);
    const c = totp(SECRET, { now: 1_700_000_031_000 });
    assert.notEqual(a, c, 'next window → different code');
  });
});
