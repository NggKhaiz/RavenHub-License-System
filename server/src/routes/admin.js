/**
 * FoxForge admin routes — apps, key issuance/management, stats, audit.
 * All guarded by JWT (+ rate budget). No secret ever leaves these responses.
 */
import express from 'express';
import { requireJWT } from '../middleware/index.js';
import { ipOf } from '../services/ratelimit.js';

export function adminRoutes({ config, license, audit, rateAdmin, db }) {
  const r = express.Router();

  r.use((req, res, next) => {
    const chk = rateAdmin.check(`adm:${ipOf(req)}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next();
  });
  r.use(requireJWT(config));

  const json = (limit = '64kb') => express.json({ limit });

  // ── apps ────────────────────────────────────────────────────────
  r.get('/apps', (req, res, next) => {
    try { res.json({ apps: license.listApps() }); } catch (e) { next(e); }
  });

  r.post('/apps', json('8kb'), (req, res, next) => {
    try {
      const { name, slug, prefix, defaultDevices } = req.body || {};
      res.json(license.createApp({ name, slug, prefix, defaultDevices }));
    } catch (e) { next(e); }
  });

  // protection bundle config (JWT) — salts + pubkey embedded into artifacts
  r.get('/apps/:slug/bundle-config', (req, res, next) => {
    try {
      const app = license.getApp(req.params.slug);
      if (!app) { res.status(404).json({ error: 'NOT_FOUND' }); return; }
      res.json({
        v: 1,
        slug: app.slug,
        keyPrefix: app.key_prefix,
        checkSalt: Buffer.from(app.key_check_salt).toString('hex'),
        hwidSalt: Buffer.from(app.hwid_salt).toString('hex'),
        publicKey: app.sign_pub,
      });
    } catch (e) { next(e); }
  });

  // ── keys ────────────────────────────────────────────────────────
  r.get('/keys', (req, res, next) => {
    try {
      const limit = Math.min(parseInt(req.query.limit, 10) || 200, 500);
      res.json({ keys: license.listLicenses(req.query.app, limit) });
    } catch (e) { next(e); }
  });

  r.post('/keys/generate', json('8kb'), (req, res, next) => {
    try {
      const { slug, expiry, maxDevices, count, note } = req.body || {};
      res.json({ created: license.issueKey({ slug, expiry, maxDevices, count, note }) });
    } catch (e) { next(e); }
  });

  r.post('/keys/:id/status', json('4kb'), (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const status = req.body?.status;
      if (!Number.isInteger(id) || !['active', 'suspended', 'revoked'].includes(status)) {
        res.status(400).json({ error: 'INVALID_FORMAT' }); return;
      }
      license.setStatus(id, status);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  r.post('/keys/:id/reset-hwid', json('4kb'), (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) { res.status(400).json({ error: 'INVALID_FORMAT' }); return; }
      license.resetHwid(id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── stats & audit ───────────────────────────────────────────────
  r.get('/stats', (req, res, next) => {
    try {
      const base = license.stats();
      const now = Date.now();
      const v24 = db.prepare(
        "SELECT COUNT(*) n FROM audit WHERE action LIKE 'license.validate%' AND ts > ?"
      ).get(now - 86_400_000).n;
      const bRows = db.prepare('SELECT status, COUNT(*) n FROM builds GROUP BY status').all();
      const builds = { pending: 0, running: 0, done: 0, failed: 0, total: 0, capacity: config.limits.buildQueueMax };
      for (const row of bRows) {
        if (row.status in builds) { builds[row.status] = row.n; builds.total += row.n; }
      }
      const fed = db.prepare('SELECT COUNT(*) n, MAX(last_seen_at) last FROM fed_nodes').get();
      res.json({
        ...base,
        validations24h: v24,
        builds,
        federation: { nodes: fed.n || 0, lastSeen: fed.last || null },
        mode: config.mode,
      });
    } catch (e) { next(e); }
  });

  r.get('/audit', (req, res, next) => {
    try {
      const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
      res.json({ entries: audit.recent(limit) });
    } catch (e) { next(e); }
  });

  r.get('/audit/verify', (req, res, next) => {
    try { res.json(audit.verify()); } catch (e) { next(e); }
  });

  return r;
}
