/**
 * FoxForge express app factory — wires config, db, services, middleware.
 * Runtime-agnostic (Bun primary, Node ≥20 floor).
 */
import express from 'express';
import path from 'node:path';
import { openDb, migrate } from './db/index.js';
import { createAuditService } from './services/audit.js';
import { createLicenseService } from './services/license.js';
import { createRateLimiter, ipOf } from './services/ratelimit.js';
import { securityHeaders, errorHandler, notFound, captureRaw } from './middleware/index.js';
import { authRoutes } from './routes/auth.js';
import { validateRoutes } from './routes/validate.js';
import { adminRoutes } from './routes/admin.js';
import { buildRoutes } from './routes/builds.js';
import { crmRoutes } from './routes/crm.js';
import { federationRoutes } from './routes/federation.js';
import { backupRoutes } from './routes/backup.js';
import { davRoutes } from './routes/dav.js';
import { createBuildService } from './services/builds.js';
import { createFedSync } from './services/fedsync.js';
import { requireJWT } from './middleware/index.js';

export async function createApp(config) {
  const bootT0 = performance.now();
  const db = await openDb(config.dbPath);
  migrate(db);

  const audit = createAuditService(db, { auditKey: config.auditKey });
  const license = createLicenseService({ db, config, audit, identity: config.identity });

  const rateGlobal = createRateLimiter({ limitPerMin: config.limits.rateGlobalPerMin });
  const rateIp = createRateLimiter({ limitPerMin: config.limits.rateIpPerMin });
  const rateAuth = createRateLimiter({ limitPerMin: config.limits.rateAuthPerMin });
  const rateValidate = createRateLimiter({ limitPerMin: config.limits.rateValidatePerMin });
  const rateAdmin = createRateLimiter({ limitPerMin: config.limits.rateIpPerMin });
  const rateFed = createRateLimiter({ limitPerMin: config.limits.rateFedPerMin });
  const builds = createBuildService({ config, db, audit });
  // P7: load engine modules in the persistent build worker while idle —
  // first build then never pays ~330ms CPU engine loading next to live traffic.
  builds.warmup();

  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('ctx', { config, services: { ipOf } });

  app.use(securityHeaders);

  // layer 1: global budget (protects process under flood)
  app.use((req, res, next) => {
    const chk = rateGlobal.check(`g:${ipOf(req)}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next();
  });
  // layer 2: per-IP (anti-scan; skip on validate? no — every route counts)
  app.use((req, res, next) => {
    const chk = rateIp.check(`ip:${ipOf(req)}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next();
  });

  app.use(express.json({ limit: config.limits.jsonBodyBytes, verify: captureRaw }));
  app.use(express.urlencoded({ extended: false, limit: '8kb' }));

  // health (public, minimal — no internals)
  app.get('/api/health', (req, res) => {
    res.json({ status: 'online', v: 1, mode: config.mode, uptime: Math.floor(process.uptime()) });
  });

  app.use('/api/auth', authRoutes({ config, db, audit, rateAuth }));
  const vRoutes = validateRoutes({ config, license, rateValidate });
  app.use('/api', vRoutes); // /api/v1/* + legacy /api/validate
  // federation (central: HMAC batch pull · node: sync trigger) — own auth, before admin
  app.use('/api/federation', federationRoutes({ config, db, license, audit, rateFed }));
  app.use('/api', buildRoutes({ config, builds, rateAdmin }));
  app.use('/api', crmRoutes({ config, db, audit, rateAdmin }));
  if (config.mode === 'node') {
    const fedSync = createFedSync({ config, db, audit });
    app.post('/api/sync', requireJWT(config), async (req, res, next) => {
      try { res.json(await fedSync.syncOnce()); } catch (e) { next(e); }
    });
    if (config.fed.intervalMs > 0) fedSync.start(config.fed.intervalMs);
    app.on('close', () => fedSync.stop());
  }
  app.use('/api', adminRoutes({ config, license, audit, rateAdmin, db }));
  // backup/restore — free-plan survival (JWT + rate budget, own router)
  app.use('/api', backupRoutes({ config, db, audit, rateAdmin }));
  app.use('/api', davRoutes({ config, db, audit, rateAdmin }));

  // static panel (self-hosted, CSP set by securityHeaders)
  const panelDir = path.join(config.root, 'panel');
  app.use('/panel', express.static(panelDir, { index: 'index.html', etag: true, maxAge: '5m', dotfiles: 'ignore' }));
  // public landing (static, zero JS, CSP-compliant: style-src 'self')
  const siteDir = path.join(config.root, 'site');
  app.use('/site', express.static(siteDir, { index: false, etag: true, maxAge: '5m', dotfiles: 'ignore' }));
  app.get('/', (req, res) => res.sendFile(path.join(siteDir, 'index.html')));
  // public docs live on GitHub Pages (Starlight, source docs-site/).
  // /docs and its subpaths 302 to the Pages URL, preserving the subpath.
  const DOCS_BASE = 'https://nggkhaiz.github.io/RavenHub-License-System';
  app.use('/docs', (req, res) => {
    const rest = req.originalUrl.replace(/^\/docs/, '') || '/';
    res.redirect(302, DOCS_BASE + (rest.startsWith('/') ? rest : `/${rest}`));
  });

  app.use(notFound);
  app.use(errorHandler);

  app.on('close', () => {
    rateGlobal.stop(); rateIp.stop(); rateAuth.stop(); rateValidate.stop(); rateAdmin.stop(); rateFed.stop(); vRoutes.stop?.();
    try { db.close(); } catch { /* already closed */ }
  });

  // P8.8 / D — structured boot metric (stderr; budget <2s asserted in tests)
  const bootMs = performance.now() - bootT0;
  try {
    process.stderr.write(JSON.stringify({ ts: Date.now(), evt: 'boot', dur_ms: Math.round(bootMs) }) + '\n');
  } catch { /* logging must never break boot */ }

  return { app, db, audit, license, builds, bootMs };
}
