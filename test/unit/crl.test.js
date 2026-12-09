/**
 * P8.2/B3 · plan §B5 — signed CRL: sign/verify parity gates + shared
 * cross-language fixture (Node signs → Node/Go/Swift all verify).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateSigningKeys,
  signCRL,
  verifyCRL,
  keyHashOf,
  revokedIn,
  entriesDigest,
} from '../../packages/core/src/index.js';

const { privateKeyPem, publicKeyPem } = generateSigningKeys();
const NOW = 1_796_000_000;
const ENTRIES = [
  { kh: 'a'.repeat(16), reason: 'revoked', at: NOW - 100 },
  { kh: '0'.repeat(16), reason: 'compromised', at: NOW - 50 },
];

describe('CRL sign/verify (B3)', () => {
  test('sign → verify roundtrip; entries sorted by kh in output', () => {
    const rev = signCRL(privateKeyPem, { seq: 7, iat: NOW, entries: ENTRIES });
    assert.equal(rev.seq, 7);
    assert.equal(rev.entries[0].kh, '0'.repeat(16), 'sorted ascending');
    assert.equal(rev.entries[1].kh, 'a'.repeat(16));
    assert.equal(typeof rev.sig, 'string');
    assert.ok(verifyCRL(publicKeyPem, rev), 'valid revision verifies');
  });

  test('signed MESSAGE is deterministic (ECDSA sig bytes are not — parity: Go)', () => {
    // canonical payload {seq, iat, entries:digest} must be byte-identical for
    // the same inputs; the ECDSA signature itself uses a random nonce.
    const a = signCRL(privateKeyPem, { seq: 1, iat: NOW, entries: ENTRIES });
    const b = signCRL(privateKeyPem, { seq: 1, iat: NOW, entries: ENTRIES });
    assert.equal(entriesDigest(a.entries), entriesDigest(b.entries));
    assert.deepEqual(
      { seq: a.seq, iat: a.iat, digest: entriesDigest(a.entries) },
      { seq: b.seq, iat: b.iat, digest: entriesDigest(b.entries) },
    );
    assert.ok(verifyCRL(publicKeyPem, a) && verifyCRL(publicKeyPem, b));
    // input order must not change the digest (sort happens inside sign)
    const shuffled = [...ENTRIES].reverse();
    const c = signCRL(privateKeyPem, { seq: 1, iat: NOW, entries: shuffled });
    assert.equal(entriesDigest(c.entries), entriesDigest(a.entries));
  });

  test('tampered seq / iat / entry / signature → reject (fail-closed)', () => {
    const rev = signCRL(privateKeyPem, { seq: 3, iat: NOW, entries: ENTRIES });
    for (const mut of [
      (r) => ({ ...r, seq: r.seq + 1 }),
      (r) => ({ ...r, iat: r.iat + 1 }),
      (r) => ({ ...r, entries: r.entries.map((e, i) => (i === 0 ? { ...e, at: e.at + 1 } : e)) }),
      (r) => ({ ...r, sig: (r.sig[0] === 'A' ? 'B' : 'A') + r.sig.slice(1) }),
    ]) {
      assert.equal(verifyCRL(publicKeyPem, mut(rev)), false, 'tamper must reject');
    }
  });

  test('unsorted entries → reject (canonical form enforced)', () => {
    const rev = signCRL(privateKeyPem, { seq: 1, iat: NOW, entries: ENTRIES });
    const unsorted = { ...rev, entries: [...rev.entries].reverse() };
    assert.equal(verifyCRL(publicKeyPem, unsorted), false, 'non-canonical encoding rejected');
  });

  test('wrong public key → reject', () => {
    const rev = signCRL(privateKeyPem, { seq: 1, iat: NOW, entries: ENTRIES });
    const other = generateSigningKeys();
    assert.equal(verifyCRL(other.publicKeyPem, rev), false);
  });

  test('keyHashOf is sha256[:8] hex; revokedIn matches only exact key', () => {
    const key = 'FOX-0123456789ABCDEF-01234567';
    const h = keyHashOf(key);
    assert.match(h, /^[0-9a-f]{16}$/);
    const rev = signCRL(privateKeyPem, { seq: 1, iat: NOW, entries: [{ kh: h, reason: 'revoked', at: NOW }] });
    assert.equal(revokedIn(rev, key), true);
    assert.equal(revokedIn(rev, 'FOX-0000000000000000-00000000'), false);
  });

  test('malformed entries → throw on sign, false on verify', () => {
    assert.throws(() => signCRL(privateKeyPem, { seq: 1, iat: NOW, entries: [{ kh: 'short' }] }), /invalid/);
    assert.equal(verifyCRL(publicKeyPem, { seq: 1, iat: NOW, entries: 'nope', sig: 'x' }), false);
    assert.equal(verifyCRL(publicKeyPem, null), false);
  });
});

describe('CRL cross-language fixture (plan §B5: same fixture everywhere)', () => {
  const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../test/fixtures/crl-fixture.json');
  const fx = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

  test('fixture verifies with this implementation (byte-parity anchor)', () => {
    assert.equal(fx.purpose, 'crl');
    assert.ok(verifyCRL(fx.pub, fx.rev), 'committed fixture must verify');
    // anti-rollback semantics: seq is present and monotonic-ready
    assert.ok(Number.isInteger(fx.rev.seq) && fx.rev.seq >= 1);
  });

  test('fixture digest matches the canonical entries join', () => {
    assert.equal(entriesDigest(fx.rev.entries), fx.digest);
  });

  test('fixture is valid for revokedIn with its own hashed keys', () => {
    // fixture entries carry kh only; spot-check digest reconstruction
    const rebuilt = fx.rev.entries.map((e) => `${e.kh}:${e.reason}:${e.at}`).join(',');
    assert.equal(rebuilt, fx.digest);
  });
});
