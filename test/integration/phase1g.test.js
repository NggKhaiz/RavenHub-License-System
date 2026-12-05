/**
 * Phase 1g — rate limit / client-IP sweep (ROADMAP §1g).
 * Attack/boundary lens (REBUILD-PLAN §7): repro first (RED), fix → GREEN.
 *
 * BUG-022  ipOf with TRUST_PROXY=1 read the LEFTMOST X-Forwarded-For hop —
 *          on Render the proxy APPENDS, so the leftmost entry is whatever
 *          the client wrote: every forged value got its own rate-limit
 *          bucket (auth/validate budgets fully evadable). render.yaml
 *          also omitted TRUST_PROXY entirely, so production ran with
 *          every client sharing ONE bucket (global auth/validate DoS
 *          coupling) and HSTS never emitted (x-forwarded-proto check
 *          behind the same flag).
 *          Fix: walk RIGHT→LEFT skipping private/reserved hops (the
 *          proxy-appended real client is the rightmost public entry;
 *          forged values sit to its left and are never reached) +
 *          render.yaml declares TRUST_PROXY=1.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const setEnv = (k, v) => { process.env[k] = v; };
const clearEnv = (k) => { delete process.env[k]; };

describe('Phase 1g · rate limit / client-IP sweep', () => {
  const reqWith = (xff, socketIp = '10.9.9.9') => ({
    headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
    socket: { remoteAddress: socketIp },
  });

  describe('ipOf (TRUST_PROXY=1)', () => {
    let ipOf;
    before(async () => {
      setEnv('TRUST_PROXY', '1');
      ({ ipOf } = await import('../../server/src/services/ratelimit.js'));
    });
    after(() => clearEnv('TRUST_PROXY'));

    test('BUG-022a: forged LEFTMOST hop is never used (Render appends)', () => {
      // client wrote '6.6.6.6'; Render appended the real client then its
      // internal hop — the key must be the rightmost PUBLIC entry
      const ip = ipOf(reqWith('6.6.6.6, 9.9.9.9, 10.0.0.5'));
      assert.equal(ip, '9.9.9.9',
        `leftmost is client-forged on Render, got ${ip}`);
    });

    test('BUG-022b: private proxy hops are skipped when walking right→left', () => {
      const ip = ipOf(reqWith('203.0.113.7, 198.51.100.20, 10.0.0.5'));
      assert.equal(ip, '198.51.100.20', `got ${ip}`);
      // IPv6 client entry in the chain
      const v6 = ipOf(reqWith('2001:db8::1, 8.8.8.8, 10.0.0.5'));
      assert.equal(v6, '8.8.8.8', `got ${v6}`);
    });

    test('BUG-022c: no XFF (or unusable chain) falls back to the socket', () => {
      assert.equal(ipOf(reqWith(undefined)), '10.9.9.9');
      assert.equal(ipOf(reqWith('10.0.0.1, 10.0.0.2')), '10.0.0.2',
        'all-private chain → rightmost hop (proxy-appended, not client-written)');
    });

    test('control: without TRUST_PROXY the socket address wins (no spoof)', () => {
      clearEnv('TRUST_PROXY');
      try {
        assert.equal(ipOf(reqWith('6.6.6.6, 9.9.9.9')), '10.9.9.9');
      } finally { setEnv('TRUST_PROXY', '1'); }
    });
  });

  describe('deployment config contract', () => {
    test('BUG-022d: render.yaml declares TRUST_PROXY (HSTS + per-IP keys)', () => {
      const yaml = fs.readFileSync(path.join(process.cwd(), 'render.yaml'), 'utf8');
      assert.match(yaml, /TRUST_PROXY/,
        'production descriptor must enable proxy awareness — otherwise all ' +
        'clients share one rate bucket and HSTS never ships');
    });

    test('BUG-022e: HSTS ships in production when proxy marks https', async () => {
      setEnv('NODE_ENV', 'production');
      setEnv('TRUST_PROXY', '1');
      try {
        const { securityHeaders } = await import('../../server/src/middleware/index.js');
        const headers = {};
        const req = { path: '/api/health', method: 'GET', secure: false, headers: { 'x-forwarded-proto': 'https' } };
        const res = { setHeader: (k, v) => { headers[k] = v; } };
        securityHeaders(req, res, () => {});
        assert.ok(headers['Strict-Transport-Security'],
          'HSTS must be emitted behind an https-terminating proxy');
      } finally {
        clearEnv('NODE_ENV');
        clearEnv('TRUST_PROXY');
      }
    });
  });
});
