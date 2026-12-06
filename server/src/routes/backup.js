/**
 * FoxForge backup/restore — free-plan survival kit.
 *
 * Render free instances have an EPHEMERAL filesystem: every redeploy wipes
 * SQLite + sealed secrets + build artifacts. This pair makes that a non-event:
 *
 *   GET  /api/backup   consistent snapshot bundle
 *                      { v:1, files: { db, secrets, master, builds/... } }
 *                      each component gzip + sha256 + size.
 *   POST /api/restore  validate EVERYTHING first (checksums, gzip, path
 *                      safety, schema migrate, AEAD secrets pair, audit
 *                      chain ↔ jwtSecret binding), stage beside the live
 *                      files, ATOMIC swap, append a restore.apply audit row
 *                      into the staged chain, then exit — Render restarts
 *                      the process on the restored data.
 *
 * Fail-closed: a bundle that does not fully verify is rejected BEFORE any
 * file is touched; a failed restore never restarts the server.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import express from 'express';
import { requireJWT } from '../middleware/index.js';
import { ipOf } from '../services/ratelimit.js';
import { readSecrets } from '../config.js';
import { openDb, migrate } from '../db/index.js';
import { createAuditService } from '../services/audit.js';
import { RavenError } from '../../../packages/core/src/errors.js';

const MAX_DB_RAW = 200 * 1024 * 1024; // sanity bound (free tier is far below)
const SAFE_REL = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
// BUG-034: the regex ALONE accepted ".." segments ([A-Za-z0-9._-]+ matches
// "..") → builds/../../../evil escaped dataDir when staging restore files.
// Segment check = exact parity with Go safeRel() (server-go backup.go).
function safeRel(name) {
  if (!SAFE_REL.test(name)) return false;
  for (const seg of name.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') return false;
  }
  return true;
}

const gzipB64 = (buf) => zlib.gzipSync(buf).toString('base64');
const ungz = (b64) => zlib.gunzipSync(Buffer.from(b64, 'base64'));
const sha256hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** auditKey derivation — MUST match config.js (hkdf from jwtSecret). */
function deriveAuditKey(jwtSecretHex) {
  return Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(jwtSecretHex, 'hex'), '', 'foxforge-audit-v1', 32)
  ).toString('hex');
}

function walkFiles(dir, relBase = '', out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relBase ? `${relBase}/${e.name}` : e.name;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, rel, out);
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

function replaceFile(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (e) {
    if (e?.code !== 'EXDEV') throw e;
    fs.copyFileSync(src, dest); // cross-device fallback (DB_PATH elsewhere)
    fs.rmSync(src, { force: true });
  }
}

export function backupRoutes({ config, db, audit, rateAdmin }) {
  const r = express.Router();

  r.use((req, res, next) => {
    const chk = rateAdmin.check(`bkp:${ipOf(req)}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    next();
  });
  r.use(requireJWT(config));

  const dataFile = (name) => path.join(config.dataDir, name);

  // ── GET /api/backup ────────────────────────────────────────────
  r.get('/backup', (req, res, next) => {
    const tmp = path.join(config.dataDir, '.backup-tmp');
    try {
      // recorded BEFORE the snapshot so the trail of this backup is inside it
      audit.record('admin', 'backup.create', String(req.user?.sub || ''), {});
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
      const snap = path.join(tmp, 'snap.db');
      db.prepare('VACUUM INTO ?').run(snap); // consistent copy, no writer stall

      const files = {};
      const add = (name, buf) => {
        if (buf.length > MAX_DB_RAW) throw new RavenError('INVALID_ARGUMENT', 'component too large');
        files[name] = { b64: gzipB64(buf), sha256: sha256hex(buf), size: buf.length };
      };

      add('db', fs.readFileSync(snap));
      const sec = dataFile('secrets.json');
      const mas = dataFile('.ffmaster');
      if (fs.existsSync(sec) !== fs.existsSync(mas)) {
        throw new RavenError('INVALID_FORMAT', 'secrets/master pair incomplete');
      }
      if (fs.existsSync(sec)) {
        add('secrets', fs.readFileSync(sec));
        add('master', fs.readFileSync(mas));
      }
      for (const rel of walkFiles(path.join(config.dataDir, 'builds'))) {
        add(`builds/${rel}`, fs.readFileSync(path.join(config.dataDir, 'builds', rel)));
      }

      res.json({ v: 1, app: 'foxforge', created_at: Date.now(), files });
    } catch (e) { next(e); }
    finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  // ── POST /api/restore ──────────────────────────────────────────
  r.post('/restore', express.json({ limit: '64mb' }), async (req, res, next) => {
    const tmp = path.join(config.dataDir, '.restore-tmp');
    let staged = null;
    try {
      const bundle = req.body?.bundle;
      if (!bundle || bundle.v !== 1 || bundle.app !== 'foxforge'
          || typeof bundle.files !== 'object' || bundle.files === null) {
        throw new RavenError('INVALID_FORMAT', 'bundle shape');
      }
      for (const n of ['db', 'secrets', 'master']) {
        if (!bundle.files[n]) throw new RavenError('INVALID_FORMAT', `missing ${n}`);
      }

      // 1) decode + verify EVERY component before touching anything live
      const decoded = {};
      for (const [name, meta] of Object.entries(bundle.files)) {
        const isCore = name === 'db' || name === 'secrets' || name === 'master';
        const isBuild = name.startsWith('builds/') && safeRel(name.slice(7));
        if (!isCore && !isBuild) throw new RavenError('INVALID_FORMAT', `illegal file name: ${name}`);
        if (!meta || typeof meta.b64 !== 'string' || typeof meta.sha256 !== 'string') {
          throw new RavenError('INVALID_FORMAT', `meta for ${name}`);
        }
        let raw;
        try { raw = ungz(meta.b64); } catch { throw new RavenError('INVALID_FORMAT', `gzip for ${name}`); }
        if (sha256hex(raw) !== meta.sha256) throw new RavenError('INVALID_FORMAT', `checksum for ${name}`);
        if (typeof meta.size === 'number' && raw.length !== meta.size) {
          throw new RavenError('INVALID_FORMAT', `size for ${name}`);
        }
        decoded[name] = raw;
      }

      // 2) stage + validate the pair together (fail-closed, live untouched)
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
      staged = tmp;
      const stageDb = path.join(tmp, 'foxforge.db');
      fs.writeFileSync(stageDb, decoded.db, { mode: 0o600 });
      fs.writeFileSync(path.join(tmp, 'secrets.json'), decoded.secrets, { mode: 0o600 });
      fs.writeFileSync(path.join(tmp, '.ffmaster'), decoded.master, { mode: 0o600 });

      const tdb = await openDb(stageDb);
      try {
        migrate(tdb); // forward-compat: older bundle → newer schema
        for (const t of ['admins', 'apps', 'licenses', 'audit']) {
          const row = tdb.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').get('table', t);
          if (!row) throw new RavenError('INVALID_FORMAT', `db missing table ${t}`);
        }
        let secrets;
        try { secrets = readSecrets(tmp); } catch { throw new RavenError('INVALID_FORMAT', 'secrets pair invalid'); }
        if (!secrets?.jwtSecret) throw new RavenError('INVALID_FORMAT', 'secrets incomplete');

        // 3) db must belong to THESE secrets (audit chain ↔ jwtSecret binding)
        const auditKey = deriveAuditKey(secrets.jwtSecret);
        const svc = createAuditService(tdb, { auditKey });
        const v = svc.verify();
        if (!v.ok) {
          throw new RavenError('INVALID_FORMAT', `audit chain mismatch (brokenAt=${v.brokenAt}) — db/secrets from different instances`);
        }
        // apply event lands INSIDE the restored chain (survives the swap)
        svc.record('admin', 'restore.apply', String(req.user?.sub || ''), { from: bundle.created_at || 0 });

        // stage build artifacts (path-safe names already verified)
        const buildNames = Object.keys(decoded).filter((n) => n.startsWith('builds/'));
        if (buildNames.length) {
          for (const n of buildNames) {
            const dest = path.join(tmp, n); // tmp/builds/<rel>
            fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
            fs.writeFileSync(dest, decoded[n], { mode: 0o600 });
          }
        }

        // 4) ATOMIC SWAP — synchronous, no await inside (single event-loop tick)
        replaceFile(stageDb, config.dbPath);
        for (const stale of [`${config.dbPath}-wal`, `${config.dbPath}-shm`]) {
          fs.rmSync(stale, { force: true });
        }
        replaceFile(path.join(tmp, 'secrets.json'), dataFile('secrets.json'));
        replaceFile(path.join(tmp, '.ffmaster'), dataFile('.ffmaster'));
        if (buildNames.length) {
          const buildsDir = path.join(config.dataDir, 'builds');
          fs.rmSync(buildsDir, { recursive: true, force: true });
          fs.renameSync(path.join(tmp, 'builds'), buildsDir);
        }
      } finally {
        try { tdb.close(); } catch { /* already closed */ }
      }
      fs.rmSync(tmp, { recursive: true, force: true });
      staged = null;

      // 5) respond, THEN exit — Render restarts the process on the new data
      res.json({ ok: true, restarting: true });
      res.on('finish', () => { setTimeout(() => process.exit(0), 150).unref?.(); });
    } catch (e) {
      if (staged) { try { fs.rmSync(staged, { recursive: true, force: true }); } catch { /* */ } }
      next(e);
    }
  });

  return r;
}
