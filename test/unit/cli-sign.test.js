/**
 * P8.3 — CLI request signing + cross-language parity fixture.
 * The SAME vector is asserted in server-go/internal/httpapi/sign_test.go
 * (TestSignMessageParityVector) — both sides must stay byte-identical.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { signMessage, signHeaders } from '../../packages/cli/src/sign.js';

const VECTOR = {
  secret: '0123456789abcdef0123456789abcdef',
  method: 'POST',
  path: '/v1/validate',
  ts: 1700000000,
  nonce: '00112233445566778899aabb',
  body: '{"slug":"demo"}',
  sha256: 'a11c6aad8fdbb33e4a5f99148d67e71c60734c20d1bec4ed8d9ae1b484c679cb',
  mac: '08aa237a0dab0401da4e292667f5dabd4e25cee3fd39369058982fc1d975969b',
};

describe('cli sign (P8.3)', () => {
  test('parity vector — byte-identical with Go SignMessage', () => {
    const mac = signMessage(VECTOR.secret, VECTOR.method, VECTOR.path, VECTOR.ts, VECTOR.nonce, VECTOR.body);
    assert.equal(mac, VECTOR.mac);
    assert.equal(mac.length, 64);
  });

  test('deterministic + sensitive to every field', () => {
    const { secret, method, path, ts, nonce, body } = VECTOR;
    const base = signMessage(secret, method, path, ts, nonce, body);
    assert.equal(signMessage(secret, method, path, ts, nonce, body), base);
    assert.notEqual(signMessage(secret, method, path, ts + 1, nonce, body), base);
    assert.notEqual(signMessage(secret, method, path, ts, 'ff' + nonce.slice(2), body), base);
    assert.notEqual(signMessage(secret, 'GET', path, ts, nonce, body), base);
    assert.notEqual(signMessage(secret, method, '/other', ts, nonce, body), base);
    assert.notEqual(signMessage(secret, method, path, ts, nonce, '{}'), base);
    assert.notEqual(signMessage('z'.repeat(32), method, path, ts, nonce, body), base);
  });

  test('signHeaders shape: ts window, 24-hex nonce, valid mac', () => {
    const h = signHeaders(VECTOR.secret, 'POST', '/v1/validate', VECTOR.body);
    assert.ok(Math.abs(Number(h['X-FF-Ts']) - Math.floor(Date.now() / 1000)) <= 2);
    assert.match(h['X-FF-Nonce'], /^[0-9a-f]{24}$/);
    const expect = signMessage(
      VECTOR.secret, 'POST', '/v1/validate',
      Number(h['X-FF-Ts']), h['X-FF-Nonce'], VECTOR.body,
    );
    assert.equal(h['X-FF-Auth'], expect);
  });

  test('nonces are single-use random (two calls differ)', () => {
    const a = signHeaders(VECTOR.secret, 'POST', '/x', '{}');
    const b = signHeaders(VECTOR.secret, 'POST', '/x', '{}');
    assert.notEqual(a['X-FF-Nonce'], b['X-FF-Nonce']);
    assert.notEqual(a['X-FF-Auth'], b['X-FF-Auth']);
  });
});
