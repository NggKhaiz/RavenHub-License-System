/**
 * FoxForge validate routes — FF1 handshake + simple fallback.
 * Public (license clients), protected by dedicated rate budget.
 */
import express from 'express';
import { PROTOCOL_VERSION } from '../../../packages/core/src/index.js';
import { ipOf, createRateLimiter } from '../services/ratelimit.js';
import { logOp } from '../services/metrics.js';

export function validateRoutes({ config, license, rateValidate }) {
  const r = express.Router();

  // Failed-outcome budget: brute-forcing keys costs rate-limited attempts even
  // when total request volume stays under the general validate budget.
  const rateKeyFail = createRateLimiter({ limitPerMin: 15 });
  // Free-claim anti-farm: sliding window per IP (new key every claim, so the
  // cap bounds issuance rate; idempotent re-claims still cost a token).
  const rateClaim = createRateLimiter({ limitPerMin: 6 });
  r.stop = () => { rateKeyFail.stop(); rateClaim.stop(); };

  const onFail = (req, res, e, next) => {
    const chk = rateKeyFail.check(`kf:${ipOf(req)}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next(e);
  };

  const budget = (req, res, next) => {
    const chk = rateValidate.check(`v4:${ipOf(req)}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next();
  };

  // handshake step 1
  r.post('/v1/handshake/init', budget, express.json({ limit: config.limits.jsonBodyBytes }), (req, res, next) => {
    try {
      const { slug, clientPub, v } = req.body || {};
      if (v !== PROTOCOL_VERSION) { res.status(400).json({ error: 'ENVELOPE_VERSION' }); return; }
      res.json(license.handshakeInit({ slug, clientPub }));
    } catch (e) { next(e); }
  });

  // handshake step 2
  r.post('/v1/handshake/verify', budget, express.json({ limit: config.limits.jsonBodyBytes }), (req, res, next) => {
    try {
      const { nonce, box, v } = req.body || {};
      if (v !== PROTOCOL_VERSION) { res.status(400).json({ error: 'ENVELOPE_VERSION' }); return; }
      res.json(license.handshakeVerify({ nonce, box }));
    } catch (e) { onFail(req, res, e, next); }
  });

  // simple plaintext fallback (SDK/legacy — still fully signed + prechecked)
  const simpleValidate = (req, res, next) => {
    const t0 = process.hrtime.bigint();
    res.on('finish', () => logOp('validate', Number(process.hrtime.bigint() - t0) / 1e6, {
      status: res.statusCode, slug: String(req.body?.slug || '').slice(0, 32),
    }));
    try {
      const { slug, key, hwid } = req.body || {};
      res.json(license.simpleValidate({ slug, key, hwid }));
    } catch (e) { onFail(req, res, e, next); }
  };
  r.post('/v1/validate', budget, express.json({ limit: config.limits.jsonBodyBytes }), simpleValidate);
  r.post('/validate', budget, express.json({ limit: config.limits.jsonBodyBytes }), simpleValidate); // legacy exact path

  // P8.7 / H2 — keyless activation (device-bound grant; policy per app)
  r.post('/v1/keyless', budget, express.json({ limit: config.limits.jsonBodyBytes }), (req, res, next) => {
    const t0 = process.hrtime.bigint();
    res.on('finish', () => logOp('keyless', Number(process.hrtime.bigint() - t0) / 1e6, {
      status: res.statusCode, slug: String(req.body?.slug || '').slice(0, 32),
    }));
    try {
      const { slug, hwid } = req.body || {};
      res.json(license.keylessActivate({ slug, hwid }));
    } catch (e) { onFail(req, res, e, next); }
  });

  // Free "get key" claim (learner tier; per-app opt-in `free_claim=open`).
  // Owner-safe: budget + per-IP window + json body cap + full audit.
  const claimLimit = (req, res, next) => {
    const chk = rateClaim.check(`cl:${ipOf(req)}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next();
  };
  const claim = (req, res, next) => {
    const t0 = process.hrtime.bigint();
    res.on('finish', () => logOp('claim', Number(process.hrtime.bigint() - t0) / 1e6, {
      status: res.statusCode, slug: String(req.body?.slug || '').slice(0, 32),
    }));
    try {
      const { slug, hwid } = req.body || {};
      res.json(license.claimFreeKey({ slug, hwid, ip: ipOf(req) }));
    } catch (e) { next(e); }
  };
  r.post('/v1/keys/claim', budget, claimLimit, express.json({ limit: config.limits.jsonBodyBytes }), claim);
  r.post('/v1/claim', budget, claimLimit, express.json({ limit: config.limits.jsonBodyBytes }), claim); // short alias

  // public key of an app (clients pin this — safe to expose)
  r.get('/v1/public-key/:slug', budget, (req, res, next) => {
    try {
      const app = license.getApp(req.params.slug);
      if (!app) { res.status(404).json({ error: 'NOT_FOUND' }); return; }
      res.json({ slug: app.slug, publicKey: app.sign_pub, algo: 'ECDSA prime256v1 SHA256', v: PROTOCOL_VERSION });
    } catch (e) { next(e); }
  });

  return r;
}
