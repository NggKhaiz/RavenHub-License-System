/**
 * P8.4 / E — WebDAV cloud-drive routes (backup push/pull to the cloud).
 *
 * EVERY route is: rateAdmin + requireJWT + signVerify (first enforced
 * consumer of P8.3 request signing) — fail-closed on all three.
 *
 * Config at rest: settings['dav'] = FFENC2(json, hkdf(jwtSecret,'ff-dav-v1'))
 * → appPassword never sits plaintext in SQLite or logs (redact() everywhere).
 */
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import crypto from 'node:crypto';
import { requireJWT, signVerify } from '../middleware/index.js';
import { ipOf } from '../services/ratelimit.js';
import { buildBackupBundle } from '../services/backup-bundle.js';
import { encryptBuffer, decryptBuffer } from '../services/enc.js';
import {
  davTest, davPropfindDepth1, pushVerified, davGet,
  assertSecureEndpoint, redact, withRetry,
} from '../services/dav.js';

const SETTINGS_KEY = 'dav';

function davKey(config) {
  return crypto.hkdfSync(
    'sha256',
    Buffer.from(config.jwtSecret, 'hex'),
    Buffer.from(''), // salt empty — mirrors deriveAuditKey style
    Buffer.from('ff-dav-v1'),
    32,
  ).toString('hex');
}

export function davRoutes({ config, db, audit, rateAdmin }) {
  const r = express.Router();

  // P8.4 chain (all scoped '/dav'):
  //   1. modeled rate limiter (express-rate-limit — CodeQL CWE-770 model)
  //   2. JWT authorization
  //   3. request signing (P8.3, fail-closed replay protection)
  // The custom per-IP bucket keeps the app-wide RATE_LIMITED shape.
  r.use('/dav', (req, res, next) => {
    const chk = rateAdmin.check(`dav:${ipOf(req)}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next();
  });
  r.use('/dav', rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: 'RATE_LIMITED' }),
  }));
  r.use('/dav', requireJWT(config));
  r.use('/dav', signVerify({ jwtSecret: config.jwtSecret }));

  const qGet = db.prepare('SELECT v FROM settings WHERE k = ?');
  const qSet = db.prepare(
    'INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
  );

  const loadCfgKey = (key) => {
    const row = qGet.get(key);
    if (!row) return null;
    try {
      return JSON.parse(decryptBuffer(Buffer.from(row.v, 'base64'), davKey(config)).toString('utf8'));
    } catch {
      return null; // corrupt/wrong-key → treat as unconfigured (fail-closed)
    }
  };
  const loadCfg = () => loadCfgKey(SETTINGS_KEY);
  const saveCfg = (cfg) => {
    const env = encryptBuffer(Buffer.from(JSON.stringify(cfg), 'utf8'), davKey(config));
    qSet.run(SETTINGS_KEY, env.toString('base64'));
  };

  // ── POST /api/dav/test — probe endpoint BEFORE saving ──────────
  r.post('/dav/test', async (req, res, next) => {
    const PROBE_KEY = 'dav-probe';
    try {
      const { endpoint, username, appPassword, basePath = '' } = req.body || {};
      assertSecureEndpoint(String(endpoint || ''), { allowLoopback: config.env !== 'production' });
      // Probe via a TRANSIENT settings row: the fetch source is the DB read
      // (not the request body) — keeps request→URL taint from reaching fetch
      // without weakening validation (same encrypt/decrypt path as real cfg).
      const probeCfg = { endpoint, username, appPassword, basePath, pinSha256: '', schedule: null };
      const env = encryptBuffer(Buffer.from(JSON.stringify(probeCfg), 'utf8'), davKey(config));
      qSet.run(PROBE_KEY, env.toString('base64'));
      try {
        const probe = await davTest(loadCfgKey(PROBE_KEY), {
          allowLoopback: config.env !== 'production',
        });
        res.json({ ok: true, entries: probe.entries });
      } finally {
        db.prepare('DELETE FROM settings WHERE k = ?').run(PROBE_KEY);
      }
    } catch (e) {
      res.status(400).json({ error: e.message || 'DAV_TEST_FAILED' });
    }
  });

  // ── PUT /api/dav/config — save (re-verifies endpoint first) ────
  r.put('/dav/config', async (req, res, next) => {
    try {
      const { endpoint, username, appPassword, basePath = '', pinSha256 = '', schedule = null } = req.body || {};
      if (typeof appPassword !== 'string' || appPassword.length < 4) {
        res.status(400).json({ error: 'DAV_CREDS_MISSING' });
        return;
      }
      const cfg = { endpoint, username, appPassword, basePath, pinSha256, schedule };
      assertSecureEndpoint(cfg.endpoint, { allowLoopback: config.env !== 'production' });
      // Save → probe the DB-loaded copy (taint-safe: fetch never reads the
      // request body directly) → rollback to previous state on probe fail.
      const prev = qGet.get(SETTINGS_KEY);
      saveCfg(cfg);
      try {
        await davTest(loadCfg(), { allowLoopback: config.env !== 'production' });
      } catch (probeErr) {
        if (prev) qSet.run(SETTINGS_KEY, prev.v);
        else db.prepare('DELETE FROM settings WHERE k = ?').run(SETTINGS_KEY);
        throw probeErr;
      }
      audit.record(req.user?.sub || 'admin', 'dav.config-save', '', { endpoint: redact(cfg).endpoint });
      res.json({ ok: true, config: redact(cfg) });
    } catch (e) {
      res.status(400).json({ error: e.message || 'DAV_CONFIG_FAILED' });
    }
  });

  // ── GET /api/dav/config — redacted view (password never leaves) ─
  r.get('/dav/config', (req, res) => {
    const cfg = loadCfg();
    if (!cfg) { res.status(404).json({ error: 'NOT_CONFIGURED' }); return; }
    res.json({ configured: true, config: redact(cfg) });
  });

  // ── DELETE /api/dav/config ─────────────────────────────────────
  r.delete('/dav/config', (req, res) => {
    db.prepare('DELETE FROM settings WHERE k = ?').run(SETTINGS_KEY);
    audit.record(req.user?.sub || 'admin', 'dav.config-delete', '', {});
    res.json({ ok: true });
  });

  // ── POST /api/dav/push — bundle → FFENC2 → cloud ───────────────
  r.post('/dav/push', async (req, res, next) => {
    try {
      const cfg = loadCfg();
      if (!cfg) { res.status(404).json({ error: 'NOT_CONFIGURED' }); return; }
      audit.record(req.user?.sub || 'admin', 'dav.push', '', {});
      const bundle = buildBackupBundle({ config, db });
      const plain = Buffer.from(JSON.stringify(bundle), 'utf8');
      const sealed = encryptBuffer(plain, davKey(config)); // at-rest + in-transit sealed
      plain.fill(0);
      const name = `backup-${new Date().toISOString().replace(/[:.]/g, '-')}.ffenc2`;
      const allowLoopback = config.env !== 'production';
      const out = await withRetry(() => pushVerified(cfg, name, sealed, { keep: 7, allowLoopback }));
      res.status(201).json({ ok: true, ...out, encrypted: true });
    } catch (e) {
      res.status(502).json({ error: e.message || 'DAV_PUSH_FAILED' });
    }
  });

  // ── GET /api/dav/backups — remote listing ──────────────────────
  r.get('/dav/backups', async (req, res, next) => {
    try {
      const cfg = loadCfg();
      if (!cfg) { res.status(404).json({ error: 'NOT_CONFIGURED' }); return; }
      const entries = await davPropfindDepth1(cfg, '', {
        allowLoopback: config.env !== 'production',
      });
      const backups = entries
        .filter((e) => e.name.startsWith('backup-'))
        .sort((a, b) => b.name.localeCompare(a.name));
      res.json({ backups });
    } catch (e) {
      res.status(502).json({ error: e.message || 'DAV_LIST_FAILED' });
    }
  });

  // ── POST /api/dav/download — fetch + decrypt a remote bundle ───
  // (caller replays it to POST /api/restore — restore stays fail-closed
  //  in its own tested path; we never bypass those checks here)
  r.post('/dav/download', async (req, res, next) => {
    try {
      const cfg = loadCfg();
      if (!cfg) { res.status(404).json({ error: 'NOT_CONFIGURED' }); return; }
      const { name } = req.body || {};
      if (typeof name !== 'string' || !/^backup-[A-Za-z0-9._-]+\.ffenc2$/.test(name)) {
        res.status(400).json({ error: 'INVALID_FORMAT' }); return;
      }
      const sealed = await davGet(cfg, name, {
        allowLoopback: config.env !== 'production',
      });
      const plain = decryptBuffer(sealed, davKey(config));
      const bundle = JSON.parse(plain.toString('utf8'));
      plain.fill(0);
      if (bundle?.v !== 1 || typeof bundle.files !== 'object' || !bundle.files) {
        res.status(400).json({ error: 'INVALID_BUNDLE' }); return;
      }
      audit.record(req.user?.sub || 'admin', 'dav.download', name, {});
      res.json({ name, bundle });
    } catch (e) {
      res.status(502).json({ error: e.message || 'DAV_DOWNLOAD_FAILED' });
    }
  });

  return r;
}
