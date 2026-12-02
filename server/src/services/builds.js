/**
 * FoxForge build queue — bounded (never unbounded RAM/disk), crash-recoverable.
 * Capacity: pending+running >= buildQueueMax → QUEUE_FULL (429).
 * One worker at a time; jobs persist in DB; source kept on disk (not in DB).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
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
    db.tx(() => {
      q.insert.run(id, slug, lang, 'pending', Date.now(), srcPath);
      audit.record('admin', 'build.enqueue', slug, { id, lang, bytes: Buffer.byteLength(source) });
    });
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
        // honor pause between jobs — jobs enqueued AFTER setPaused(true)
        // must never start while an earlier pump is in flight (BUG-018)
        if (paused) break;
        const job = q.oldestPending.get();
        if (!job) break;
        const upd = q.setRunning.run(Date.now(), job.id);
        if (Number(upd.changes) === 0) continue; // raced — re-read
        try {
          const artifact = await execute(job);
          db.tx(() => {
            q.finish.run('done', '', artifact, Date.now(), job.id);
            audit.record('admin', 'build.done', job.slug, { id: job.id, lang: job.lang });
          });
        } catch (e) {
          const code = typeof e?.code === 'string' ? e.code : 'BUILD_FAILED';
          db.tx(() => {
            q.finish.run('failed', String(code).slice(0, 64), '', Date.now(), job.id);
            audit.record('admin', 'build.failed', job.slug, { id: job.id, lang: job.lang, code });
          });
        }
        // raw source is transient — the artifact stays for download
        // (bounded disk contract; BUG-019)
        try { fs.unlinkSync(job.src_path); } catch { /* already gone */ }
      }
    } finally {
      pumping = false;
    }
  }

  async function execute(job) {
    const src = fs.readFileSync(job.src_path, 'utf8');
    if (src.length === 0) throw new RavenError('INVALID_FORMAT', 'empty source');
    // licenseConfig for engines that need it (js/go/rust) — built on main thread (DB access)
    let licenseConfig = null;
    if (job.lang !== 'lua') {
      const app = db.prepare('SELECT * FROM apps WHERE slug = ?').get(job.slug);
      if (!app) throw new RavenError('INVALID_FORMAT', 'unknown app');
      licenseConfig = {
        v: 1,
        slug: app.slug,
        apiBase: config.publicBase || `http://127.0.0.1:${config.port}`,
        checkSalt: Buffer.from(app.key_check_salt).toString('hex'),
        hwidSalt: Buffer.from(app.hwid_salt).toString('hex'),
        publicKey: app.sign_pub,
      };
    }
    const outDir = path.join(config.dataDir, 'builds', job.id);
    return runWorker({
      lang: job.lang,
      srcPath: job.src_path,
      outDir,
      licenseConfig,
    });
  }

  // ── P7: PERSISTENT worker thread ──────────────────────────────────────────
  // One long-lived isolate: engine modules stay import-cached (a warm build
  // runs only protect ~10-50ms; cold engine loading ~330ms CPU is paid once
  // at warmup, during boot-idle — otherwise it contends with API traffic and
  // blows the p95 ≤5ms budget). Jobs correlate by {id}; serialized on one chain.
  // resourceLimits give the engine its own heap while the API process stays
  // capped low for the RSS budget (§2.3 ≤120MB).
  let worker = null;
  let jobSeq = 0;
  let idleTimer = null;
  const jobs = new Map();

  // release the warm engine isolate after BUILD_WORKER_IDLE_MS of no builds —
  // steady-state RSS budget (§2.3 ≤120MB) applies when the queue is idle.
  function scheduleIdleKill() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (worker && jobs.size === 0) {
        worker.terminate();
        worker = null;
      }
    }, config.limits?.buildWorkerIdleMs ?? 60_000);
    idleTimer.unref?.();
  }

  function failAllJobs(err) {
    for (const [, job] of jobs) {
      clearTimeout(job.timer);
      job.reject(err);
    }
    jobs.clear();
    worker = null;
    scheduleIdleKill();
  }

  function ensureWorker() {
    if (worker) return worker;
    const w = new Worker(new URL('./buildworker.js', import.meta.url), {
      workerData: {},
      resourceLimits: {
        maxOldGenerationSizeMb: 128,
        maxYoungGenerationSizeMb: 16,
      },
    });
    worker = w;
    w.on('message', (msg) => {
      const job = jobs.get(msg.id);
      if (!job) return; // timed-out or warmed-up stale reply
      jobs.delete(msg.id);
      clearTimeout(job.timer);
      if (msg.ok) job.resolve(msg.artifact ?? true);
      else job.reject(Object.assign(new Error(msg.message || 'build failed'), { code: msg.code || 'BUILD_FAILED' }));
      scheduleIdleKill();
    });
    // identity guards: a stale error/exit from a REPLACED isolate must not
    // fail the new worker's jobs or drop its reference (defensive — the
    // timeout path terminates the old worker right before a new enqueue)
    w.on('error', (err) => {
      if (worker !== w) return;
      failAllJobs(Object.assign(err, { code: err.code || 'BUILD_FAILED' }));
    });
    w.on('exit', (code) => {
      if (worker !== w) return; // stale exit — replacement owns the queue
      worker = null;
      if (jobs.size) {
        failAllJobs(Object.assign(new Error('worker exited ' + code), { code: 'BUILD_FAILED' }));
      }
    });
    return w;
  }

  function runWorker(workerData) {
    return new Promise((resolve, reject) => {
      clearTimeout(idleTimer); // active build — keep the warm worker
      const w = ensureWorker();
      const id = ++jobSeq;
      const timer = setTimeout(() => {
        jobs.delete(id);
        const dying = worker;
        worker = null;
        dying?.terminate();
        scheduleIdleKill();
        reject(Object.assign(new Error('build timeout'), { code: 'BUILD_TIMEOUT' }));
      }, 180_000);
      jobs.set(id, { resolve, reject, timer });
      w.postMessage({ id, ...workerData });
    });
  }

  /** Pre-load engines in the worker while the server is idle (fire & forget). */
  function warmup() {
    try {
      const w = ensureWorker();
      const id = ++jobSeq;
      const timer = setTimeout(() => { jobs.delete(id); }, 60_000);
      jobs.set(id, { resolve: () => {}, reject: () => {}, timer });
      w.postMessage({ id, warmup: true });
    } catch { /* best-effort */ }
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

  return { enqueue, get, stats, pump, artifactPath, setPaused, warmup };
}
