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
import { securityHeaders, errorHandler, notFound } from './middleware/index.js';
import { authRoutes } from './routes/auth.js';
import { validateRoutes } from './routes/validate.js';
import { adminRoutes } from './routes/admin.js';

export async function createApp(config) {
  const db = await openDb(config.dbPath);
  migrate(db);

  const audit = createAuditService(db, { auditKey: config.auditKey });
  const license = createLicenseService({ db, config, audit, identity: config.identity });

  const rateGlobal = createRateLimiter({ limitPerMin: config.limits.rateGlobalPerMin });
  const rateIp = createRateLimiter({ limitPerMin: config.limits.rateIpPerMin });
  const rateAuth = createRateLimiter({ limitPerMin: config.limits.rateAuthPerMin });
  const rateValidate = createRateLimiter({ limitPerMin: config.limits.rateValidatePerMin });
  const rateAdmin = createRateLimiter({ limitPerMin: config.limits.rateIpPerMin });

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

  app.use(express.json({ limit: config.limits.jsonBodyBytes }));
  app.use(express.urlencoded({ extended: false, limit: '8kb' }));

  // health (public, minimal — no internals)
  app.get('/api/health', (req, res) => {
    res.json({ status: 'online', v: 1, mode: config.mode, uptime: Math.floor(process.uptime()) });
  });

  app.use('/api/auth', authRoutes({ config, db, audit, rateAuth }));
  const vRoutes = validateRoutes({ config, license, rateValidate });
  app.use('/api', vRoutes); // /api/v1/* + legacy /api/validate
  app.use('/api', adminRoutes({ config, license, audit, rateAdmin }));

  // static panel (self-hosted, CSP set by securityHeaders)
  const panelDir = path.join(config.root, 'panel');
  app.use('/panel', express.static(panelDir, { index: 'index.html', etag: true, maxAge: '5m' }));
  app.get('/', (req, res) => res.redirect(302, '/panel/'));

  app.use(notFound);
  app.use(errorHandler);

  app.on('close', () => {
    rateGlobal.stop(); rateIp.stop(); rateAuth.stop(); rateValidate.stop(); rateAdmin.stop(); vRoutes.stop?.();
    try { db.close(); } catch { /* already closed */ }
  });

  return { app, db, audit, license };
}
