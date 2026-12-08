/**
 * P8.3 — Node signVerify middleware (parity with Go httpapi/sign.go).
 * Mock req/res — no server boot needed.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';

import { deriveSignSecret, signVerify, captureRaw } from '../../server/src/middleware/index.js';
import { signHeaders, signMessage } from '../../packages/cli/src/sign.js';

const JWT_SECRET = 'aa'.repeat(32); // 64-hex
const TOKEN = 'header.payload.sig-liked-token';

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    headers: {},
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; return this; },
    setHeader(k, v) { this.headers[k] = v; },
  };
  return res;
}

function mockReq({ method = 'POST', url = '/api/dav', headers = {}, body = undefined } = {}) {
  const raw = body === undefined ? undefined : Buffer.from(body);
  return {
    method,
    url,
    originalUrl: url,
    headers,
    rawBody: raw,
    body,
  };
}

function signedHeaders(method, url, body) {
  const secret = deriveSignSecret(JWT_SECRET, TOKEN);
  const h = signHeaders(secret, method, url, body ?? '');
  // Node lowercases header names on the wire — mirror that here.
  const out = {};
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v;
  out.authorization = `Bearer ${TOKEN}`;
  return out;
}

describe('signVerify middleware (P8.3)', () => {
  test('deriveSignSecret: deterministic, token-bound, 64-hex', () => {
    const a = deriveSignSecret(JWT_SECRET, TOKEN);
    const b = deriveSignSecret(JWT_SECRET, TOKEN);
    assert.equal(a, b);
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.notEqual(a, deriveSignSecret(JWT_SECRET, TOKEN + 'x'));
    assert.notEqual(a, deriveSignSecret('bb'.repeat(32), TOKEN));
  });

  test('valid signed request passes (POST + rawBody)', () => {
    const body = '{"endpoint":"https://x/"}';
    const req = mockReq({ headers: signedHeaders('POST', '/api/dav', body), body });
    const res = mockRes();
    let called = false;
    signVerify({ jwtSecret: JWT_SECRET })(req, res, () => { called = true; });
    assert.ok(called, `expected next(), got ${res.statusCode} ${JSON.stringify(res.body)}`);
  });

  test('missing headers → SIGN_MISSING fail-closed', () => {
    const req = mockReq({ headers: { Authorization: `Bearer ${TOKEN}` } });
    const res = mockRes();
    signVerify({ jwtSecret: JWT_SECRET })(req, res, () => assert.fail('must not pass'));
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error, 'SIGN_MISSING');
  });

  test('tampered body → SIGN_BAD', () => {
    const headers = signedHeaders('POST', '/api/dav', '{"a":1}');
    const req = mockReq({ headers, body: '{"a":2}' }); // rawBody differs
    const res = mockRes();
    signVerify({ jwtSecret: JWT_SECRET })(req, res, () => assert.fail('must not pass'));
    assert.equal(res.body.error, 'SIGN_BAD');
  });

  test('stale ts → SIGN_STALE', () => {
    const headers = signedHeaders('POST', '/api/dav', '');
    headers['x-ff-ts'] = String(Number(headers['x-ff-ts']) - 600);
    const req = mockReq({ headers, body: '' });
    const res = mockRes();
    signVerify({ jwtSecret: JWT_SECRET })(req, res, () => assert.fail('must not pass'));
    assert.equal(res.body.error, 'SIGN_STALE');
  });

  test('replayed nonce → SIGN_REPLAY (second use dies)', () => {
    const body = '{"x":1}';
    const headers = signedHeaders('POST', '/api/dav', body);
    const run = () => {
      const req = mockReq({ headers, body });
      const res = mockRes();
      let ok = false;
      signVerify({ jwtSecret: JWT_SECRET })(req, res, () => { ok = true; });
      return { ok, res };
    };
    const first = run();
    assert.ok(first.ok, 'first use passes');
    const second = run();
    assert.ok(!second.ok);
    assert.equal(second.res.body.error, 'SIGN_REPLAY');
  });

  test('wrong token in Authorization → SIGN_BAD (secret mismatch)', () => {
    const body = '{}';
    const headers = signedHeaders('POST', '/api/dav', body);
    headers.authorization = 'Bearer ' + TOKEN + 'tampered';
    const req = mockReq({ headers, body });
    const res = mockRes();
    signVerify({ jwtSecret: JWT_SECRET })(req, res, () => assert.fail('must not pass'));
    assert.equal(res.body.error, 'SIGN_BAD');
  });

  test('POST without rawBody → SIGN_NO_RAWBODY (route misconfig caught)', () => {
    const headers = signedHeaders('POST', '/api/dav', '{}');
    const req = mockReq({ headers });
    req.rawBody = undefined;
    const res = mockRes();
    signVerify({ jwtSecret: JWT_SECRET })(req, res, () => assert.fail('must not pass'));
    assert.equal(res.body.error, 'SIGN_NO_RAWBODY');
  });

  test('GET with no body → empty-body MAC passes', () => {
    const headers = signedHeaders('GET', '/api/dav', '');
    const req = mockReq({ method: 'GET', headers });
    req.rawBody = undefined;
    const res = mockRes();
    let called = false;
    signVerify({ jwtSecret: JWT_SECRET })(req, res, () => { called = true; });
    assert.ok(called, `GET must pass: ${JSON.stringify(res.body)}`);
  });

  test('cross-language: CLI signHeaders verify by Go-style manual MAC', () => {
    // manual recompute exactly as sign.go does (regression guard if either side drifts)
    const body = '{"k":"v"}';
    const secret = deriveSignSecret(JWT_SECRET, TOKEN);
    const h = signHeaders(secret, 'PUT', '/api/dav?x=1', body);
    const path = '/api/dav'; // query stripped
    const ts = Number(h['X-FF-Ts']);
    const sum = createHash('sha256').update(Buffer.from(body)).digest('hex');
    const expect = createHmac('sha256', secret)
      .update(`PUT|${path}|${ts}|${h['X-FF-Nonce']}|${sum}`).digest('hex');
    assert.equal(h['X-FF-Auth'], expect);
    assert.equal(signMessage(secret, 'PUT', path, ts, h['X-FF-Nonce'], body), expect);
  });

  test('captureRaw stores exact bytes', () => {
    const req = {};
    captureRaw(req, {}, Buffer.from('{"z":9}'));
    assert.equal(req.rawBody.toString(), '{"z":9}');
  });
});
