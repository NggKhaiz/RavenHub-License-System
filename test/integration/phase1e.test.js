/**
 * Phase 1e — build queue sweep (ROADMAP §1e).
 * Attack/boundary lens (REBUILD-PLAN §7): repro first (RED), fix → GREEN.
 *
 * BUG-018  setPaused(true) only blocked pump ENTRY — an already-active
 *          pump kept draining, so jobs enqueued AFTER the pause still
 *          started (pause never applied to post-pause work while a
 *          build was in flight). Maintenance/drain contract broken.
 * BUG-019  source files (${id}.src) were never unlinked after job
 *          completion — every build leaked its source on disk forever,
 *          contradicting the "bounded disk" service contract (artifacts
 *          stay by design; the raw source must not).
 *
 * Service-level (no HTTP): createBuildService against a temp DB.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, migrate } from '../../server/src/db/index.js';
import { createBuildService } from '../../server/src/services/builds.js';

const waitFor = async (fn, ms = 15_000) => {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 25));
  }
};

describe('Phase 1e · build queue sweep', () => {
  let tmp, db, svc;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p1e-'));
    db = await openDb(path.join(tmp, 'x.db'));
    migrate(db);
    svc = createBuildService({
      config: {
        dataDir: tmp,
        port: 0,
        publicBase: '',
        limits: { buildQueueMax: 6, buildSourceMax: 65_536, buildWorkerIdleMs: 60_000 },
      },
      db,
      audit: { record: () => {} },
    });
  });

  after(() => {
    db?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const jobRow = (id) => db.prepare('SELECT status, src_path, artifact FROM builds WHERE id = ?').get(id);
  const settled = (id) => ['done', 'failed'].includes(jobRow(id)?.status);

  // ── BUG-018 ─────────────────────────────────────────────────────
  test('BUG-018: jobs enqueued after setPaused(true) never start while pump active', async () => {
    // A starts the pump (running); pause mid-flight; B arrives after pause
    const a = svc.enqueue({ slug: 'p1e', lang: 'lua', source: "print('job-a')\n" });
    svc.setPaused(true); // pump is active right now (A in flight)
    const b = svc.enqueue({ slug: 'p1e', lang: 'lua', source: "print('job-b')\n" });

    await waitFor(() => settled(a.id), 20_000);
    const statusB = jobRow(b.id).status;
    assert.equal(statusB, 'pending',
      `post-pause job must wait for resume, got ${statusB}`);

    // resume → B completes
    svc.setPaused(false);
    await waitFor(() => settled(b.id), 20_000);
    assert.equal(jobRow(b.id).status, 'done', 'resume drains the paused job');
  });

  // ── BUG-019 ─────────────────────────────────────────────────────
  test('BUG-019: source file unlinked after job settles (failed + done)', async () => {
    svc.setPaused(false); // independent of the previous test's pause state
    // failed path: js build against a missing app (fails before the worker)
    const f = svc.enqueue({ slug: 'no-such-app', lang: 'js', source: 'console.log(1);\n' });
    await waitFor(() => settled(f.id), 20_000);
    const rowF = jobRow(f.id);
    assert.equal(rowF.status, 'failed', 'precondition: job failed');
    assert.ok(!fs.existsSync(rowF.src_path),
      `source must be unlinked after failure, still present: ${rowF.src_path}`);

    // done path: lua build (no app needed) — source cleaned, artifact kept
    const d = svc.enqueue({ slug: 'p1e', lang: 'lua', source: "print('keep-artifact')\n" });
    await waitFor(() => settled(d.id), 30_000);
    const rowD = jobRow(d.id);
    assert.equal(rowD.status, 'done', `job failed: ${rowD.artifact}`);
    assert.ok(!fs.existsSync(rowD.src_path),
      `source must be unlinked after success, still present: ${rowD.src_path}`);
    assert.ok(rowD.artifact && fs.existsSync(rowD.artifact), 'artifact survives for download');
  });
});
