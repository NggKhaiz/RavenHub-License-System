/**
 * BUG-042 regression — readCookie must fail closed on malformed percent
 * encoding. Caught by test/fuzz/run.mjs (cookie target, iteration 2):
 * decodeURIComponent('%zz') throws URIError → refresh/logout turned a
 * client-controlled cookie into a500 instead of401/ok.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readCookie, REFRESH_COOKIE } from '../../server/src/middleware/index.js';

const cookieReq = (header) => ({ headers: { cookie: header } });

describe('readCookie fail-closed decoding', () => {
  test('well-formed cookie decodes', () => {
    assert.equal(readCookie(cookieReq('ff_rt=abc123; other=1'), REFRESH_COOKIE), 'abc123');
    assert.equal(readCookie(cookieReq('a=1; ff_rt=' + encodeURIComponent('x y;z=%')), REFRESH_COOKIE), 'x y;z=%');
  });

  test('malformed % sequence → null (was URIError →500)', () => {
    for (const bad of ['%zz', '%', '%e0%a4', 'ff_rt=%zz', 'a=1; ff_rt=%gg; b=2', '%c3%28']) {
      assert.equal(readCookie(cookieReq(bad), REFRESH_COOKIE), null,
        `malformed ${JSON.stringify(bad)} must yield null, not throw`);
    }
  });

  test('missing cookie / missing name → null', () => {
    assert.equal(readCookie({ headers: {} }, REFRESH_COOKIE), null);
    assert.equal(readCookie(cookieReq('other=x'), REFRESH_COOKIE), null);
    assert.equal(readCookie(cookieReq(''), REFRESH_COOKIE), null);
  });

  test('value containing = survives (base64-ish tokens)', () => {
    assert.equal(readCookie(cookieReq('ff_rt=ab=cd=ef'), REFRESH_COOKIE), 'ab=cd=ef');
  });
});
