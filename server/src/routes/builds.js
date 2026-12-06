/**
 * FoxForge build routes — server-side builds (optional; local CLI is default).
 * POST /builds → enqueue (429 QUEUE_FULL when at capacity)
 * GET  /builds/:id → status (never leaks paths/secrets)
 * GET  /builds/:id/artifact → download when done
 */
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { requireJWT } from '../middleware/index.js';
import { ipOf } from '../services/ratelimit.js';
import { zipDir } from '../services/zip.js';

export function buildRoutes({ config, builds, rateAdmin }) {
  const r = express.Router();

  r.use((req, res, next) => {
    const chk = rateAdmin.check(`bld:${ipOf(req)}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next();
  });
  r.use(requireJWT(config));

  const kb = Math.max(8, Math.ceil(config.limits.buildSourceMax / 1024) + 16);

  r.post('/builds', express.json({ limit: `${kb}kb` }), (req, res, next) => {
    try {
      const { slug, lang, source } = req.body || {};
      res.status(201).json(builds.enqueue({ slug, lang, source }));
    } catch (e) { next(e); }
  });

  r.get('/builds/:id', (req, res, next) => {
    try {
      const job = builds.get(req.params.id);
      if (!job) { res.status(404).json({ error: 'NOT_FOUND' }); return; }
      res.json(job);
    } catch (e) { next(e); }
  });

  r.get('/builds/:id/artifact', (req, res, next) => {
    try {
      const full = builds.artifactPath(req.params.id);
      if (!full || !fs.existsSync(full)) { res.status(404).json({ error: 'NOT_FOUND' }); return; }
      if (fs.statSync(full).isDirectory()) {
        // BUG-035: js/go/rust engines return `out` = a dist FOLDER —
        // res.download() hit EISDIR →500 while hasArtifact:true. Zip in
        // memory as <id>.zip (Go archive/zip parity).
        const zip = zipDir(full);
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${req.params.id}.zip"`);
        res.setHeader('Content-Length', String(zip.length));
        res.end(zip);
        return;
      }
      res.download(full, path.basename(full), (err) => {
        if (err && !res.headersSent) next(err);
      });
    } catch (e) { next(e); }
  });

  return r;
}
