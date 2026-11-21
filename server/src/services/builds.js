/**
 * FoxForge build queue — bounded (never unbounded RAM/disk), crash-recoverable.
 * Capacity: pending+running >= buildQueueMax → QUEUE_FULL (429).
 * One worker at a time; jobs persist in DB; source kept on disk (not in DB).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { RavenError } from '../../../packages/core/src/errors.js';

const LANGS = new Set(['lua', 'js', 'go', 'rust']);

export function createBuildService({ config, db, audit }) {
  const outRoot = path.join(config.dataDir, 'builds');
  fs.mkdirSync(outRoot, { recursive: true, mode: 0o700 });

  const q = {
    insert: db.prepare(
      'INSERT INTO builds (id, slug, lang, status, created_at, src_path) VALUES (?,?,?,?,?,?)'
    ),
    byId: db.prepare('SELECT * FROM builds WHERE id = ?'),
    oldestPending: db.prepare(
      "SELECT * FROM builds WHERE status = 'pending' ORDER BY created_at ASC, id ASC LIMIT 1"
    ),
    setRunning: db.prepare("UPDATE builds SET status='running', started_at=? WHERE id=? AND status='pending'"),
    finish: db.prepare('UPDATE builds SET status=?, error=?, artifact=?, finished_at=? WHERE id=?'),
    counts: db.prepare("SELECT status, COUNT(*) n FROM builds GROUP BY status"),
    recover: db.prepare("UPDATE builds SET status='pending' WHERE status='running'"),
  };
  q.recover.run(); // crash recovery: jobs interrupted mid-run go back to queue

  function countActive() {
    const rows = q.counts.all();
    let n = 0;
    for (const r of rows) if (r.status === 'pending' || r.status === 'running') n += r.n;
    return n;
  }

  function enqueue({ slug, lang, source }) {
    if (!slug || typeof slug !== 'string') throw new RavenError('INVALID_FORMAT', 'slug required');
    if (!LANGS.has(lang)) throw new RavenError('INVALID_FORMAT', 'lang must be lua|js|go|rust');
    if (typeof source !== 'string' || source.length === 0) {
      throw new RavenError('INVALID_FORMAT', 'source required');
    }
    if (Buffer.byteLength(source, 'utf8') > config.limits.buildSourceMax) {
      throw new RavenError('INVALID_ARGUMENT', 'source too large');
    }
    if (countActive() >= config.limits.buildQueueMax) {
      throw new RavenError('QUEUE_FULL', 'build queue is full');
    }
    const id = crypto.randomBytes(6).toString('hex');
    const srcPath = path.join(outRoot, `${id}.src`);
    fs.writeFileSync(srcPath, source, { mode: 0o600 });
    q.insert.run(id, slug, lang, 'pending', Date.now(), srcPath);
    audit.record('admin', 'build.enqueue', slug, { id, lang, bytes: Buffer.byteLength(source) });
    pump(); // fire and forget — worker runs async
    return { id, status: 'pending' };
  }

  let pumping = false;
  let paused = false;
  /** Pause worker (maintenance/drain). Enqueue still counts against capacity. */
  function setPaused(v) { paused = !!v; if (!paused) pump(); }

  async function pump() {
    if (pumping || paused) return;
    pumping = true;
    try {
      for (;;) {
        const job = q.oldestPending.get();
        if (!job) break;
        const upd = q.setRunning.run(Date.now(), job.id);
        if (Number(upd.changes) === 0) continue; // raced — re-read
        try {
          const artifact = await execute(job);
          q.finish.run('done', '', artifact, Date.now(), job.id);
          audit.record('admin', 'build.done', job.slug, { id: job.id, lang: job.lang });
        } catch (e) {
          const code = typeof e?.code === 'string' ? e.code : 'BUILD_FAILED';
          q.finish.run('failed', String(code).slice(0, 64), '', Date.now(), job.id);
          audit.record('admin', 'build.failed', job.slug, { id: job.id, lang: job.lang, code });
        }
      }
    } finally {
      pumping = false;
    }
  }

  async function execute(job) {
    const src = fs.readFileSync(job.src_path, 'utf8');
    const idDir = path.join(outRoot, job.id);
    if (job.lang === 'lua') {
      const { protect } = await import('../../../packages/engines/lua/src/protect.js');
      const seed = (Date.now() ^ crypto.randomInt(1, 0x7fffffff)) >>> 0;
      const r = protect(src, { seed, buildId: job.id, profile: 'max' });
      const artifact = path.join(outRoot, `${job.id}.lua`);
      fs.writeFileSync(artifact, r.code, { mode: 0o600 });
      return artifact;
    }
    if (job.lang === 'js') {
      const app = db.prepare('SELECT * FROM apps WHERE slug = ?').get(job.slug);
      if (!app) throw new RavenError('INVALID_FORMAT', 'unknown app');
      fs.mkdirSync(idDir, { recursive: true });
      const entry = path.join(idDir, 'entry.js');
      fs.writeFileSync(entry, src, { mode: 0o600 });
      const { protect } = await import('../../../packages/engines/node/src/index.js');
      const apiBase = config.publicBase || `http://127.0.0.1:${config.port}`;
      const r = await protect({
        entry,
        out: path.join(idDir, 'dist'),
        profile: 'standard',
        licenseConfig: {
          v: 1,
          slug: app.slug,
          apiBase,
          checkSalt: Buffer.from(app.key_check_salt).toString('hex'),
          hwidSalt: Buffer.from(app.hwid_salt).toString('hex'),
          publicKey: app.sign_pub,
        },
      });
      return r.out;
    }
    if (job.lang === 'go') {
      const { protect, hasGo } = await import('../../../packages/engines/go/src/index.js');
      if (!hasGo()) throw Object.assign(new Error('go toolchain missing'), { code: 'TOOLCHAIN_MISSING' });
      const app = db.prepare('SELECT * FROM apps WHERE slug = ?').get(job.slug);
      if (!app) throw new RavenError('INVALID_FORMAT', 'unknown app');
      fs.mkdirSync(idDir, { recursive: true });
      const entry = path.join(idDir, 'main.go');
      fs.writeFileSync(entry, src, { mode: 0o600 });
      const r = await protect({
        entry,
        out: path.join(idDir, 'dist'),
        profile: 'standard',
        licenseConfig: {
          v: 1,
          slug: app.slug,
          apiBase: config.publicBase || '',
          checkSalt: Buffer.from(app.key_check_salt).toString('hex'),
          hwidSalt: Buffer.from(app.hwid_salt).toString('hex'),
          publicKey: app.sign_pub,
        },
      });
      return r.out;
    }
    if (job.lang === 'rust') {
      const { protect, hasCargo } = await import('../../../packages/engines/rust/src/index.js');
      if (!hasCargo()) throw Object.assign(new Error('cargo toolchain missing'), { code: 'TOOLCHAIN_MISSING' });
      const app = db.prepare('SELECT * FROM apps WHERE slug = ?').get(job.slug);
      if (!app) throw new RavenError('INVALID_FORMAT', 'unknown app');
      fs.mkdirSync(idDir, { recursive: true });
      const entry = path.join(idDir, 'main.rs');
      fs.writeFileSync(entry, src, { mode: 0o600 });
      const r = await protect({
        entry,
        out: path.join(idDir, 'dist'),
        profile: 'standard',
        licenseConfig: {
          v: 1,
          slug: app.slug,
          apiBase: config.publicBase || '',
          checkSalt: Buffer.from(app.key_check_salt).toString('hex'),
          hwidSalt: Buffer.from(app.hwid_salt).toString('hex'),
          publicKey: app.sign_pub,
        },
      });
      return r.out;
    }
    throw new RavenError('INVALID_FORMAT', 'unsupported lang');
  }

  function get(id) {
    const job = q.byId.get(String(id || ''));
    if (!job) return null;
    // never expose filesystem paths to API clients
    return {
      id: job.id, slug: job.slug, lang: job.lang, status: job.status,
      error: job.error, created_at: job.created_at,
      started_at: job.started_at, finished_at: job.finished_at,
      hasArtifact: job.status === 'done' && !!job.artifact,
    };
  }

  function artifactPath(id) {
    const job = q.byId.get(String(id || ''));
    if (!job || job.status !== 'done' || !job.artifact) return null;
    return job.artifact;
  }

  function stats() {
    const out = { pending: 0, running: 0, done: 0, failed: 0 };
    for (const r of q.counts.all()) if (r.status in out) out[r.status] = r.n;
    out.total = out.pending + out.running + out.done + out.failed;
    out.capacity = config.limits.buildQueueMax;
    return out;
  }

  return { enqueue, get, stats, pump, artifactPath, setPaused };
}
