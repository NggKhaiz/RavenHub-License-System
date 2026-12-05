/**
 * Phase 1f — audit chain sweep (ROADMAP §1f).
 * Attack/boundary lens (REBUILD-PLAN §7): repro first (RED), fix → GREEN.
 *
 * BUG-020  verify(limit = 10000) contradicted its own contract
 *          ("Verify whole chain") — any tampering beyond the first
 *          10 000 rows went undetected, and real chains pass 10k in
 *          days of validations. /audit/verify + CEO health both used
 *          the silent prefix-only check.
 * BUG-021  auth.bootstrap-denied recorded the caller's raw IP as the
 *          audit subject — the module header promises "Entries never
 *          contain raw IPs or secrets".
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('Phase 1f · audit sweep', () => {
  // ── BUG-021 (HTTP boot) ─────────────────────────────────────────
  describe('bootstrap-denied carries no raw IP', () => {
    let server, base, tmp, dbPath;

    before(async () => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p1f-'));
      dbPath = path.join(tmp, 'x.db');
      process.env.DATA_DIR = path.join(tmp, 'data');
      process.env.DB_PATH = dbPath;
      process.env.RATE_LIMIT_AUTH = '100';
      const { loadConfig } = await import('../../server/src/config.js');
      const { createApp } = await import('../../server/src/app.js');
      const ctx = await createApp(loadConfig({ withIdentity: true }));
      await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
      base = `http://127.0.0.1:${server.address().port}`;
      const first = await fetch(`${base}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ username: 'p1fadmin', password: 'Phase1f-Pass-77321!' }),
      });
      assert.equal(first.status, 200, 'first admin exists');
    });

    after(() => {
      server?.close();
      for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_AUTH']) delete process.env[k];
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('BUG-021: second bootstrap is denied WITHOUT recording the caller IP', async () => {
      const res = await fetch(`${base}/api/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ username: 'evil', password: 'Evil-Pass-99999!' }),
      });
      assert.equal(res.status, 403);
      assert.equal((await res.json()).error, 'SETUP_LOCKED');

      const { default: Database } = await import('better-sqlite3');
      const db = new Database(dbPath);
      try {
        const row = db.prepare("SELECT subject, detail FROM audit WHERE action = 'auth.bootstrap-denied'").get();
        assert.ok(row, 'denial is audited');
        assert.equal(row.subject, '',
          `raw IP/PII must not enter the chain, got subject=${JSON.stringify(row.subject)}`);
        assert.ok(!/\d+\.\d+\.\d+\.\d+|::|127\.0\.0\.1/.test(String(row.detail)),
          `detail must not smuggle the IP either: ${row.detail}`);
      } finally { db.close(); }
    });
  });

  // ── BUG-020 (service-level, deep chain) ─────────────────────────
  describe('verify covers the whole chain', () => {
    let tmp, db, audit;
    const KEY = 'cd'.repeat(32);

    before(async () => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p1f2-'));
      const { openDb, migrate } = await import('../../server/src/db/index.js');
      const { createAuditService } = await import('../../server/src/services/audit.js');
      db = await openDb(path.join(tmp, 'x.db'));
      migrate(db);
      audit = createAuditService(db, { auditKey: KEY });
      // build a chain deeper than the old 10 000-row verify prefix
      for (let i = 0; i < 10_002; i++) {
        audit.recordDeferred('admin', 'test.row', String(i % 7), { i });
      }
      audit.drain();
      const n = db.prepare('SELECT COUNT(*) AS n FROM audit').get().n;
      assert.ok(n >= 10_002, `chain depth precondition, got ${n}`);
    });

    after(() => {
      db?.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('BUG-020: tamper BEYOND row 10 000 is detected (whole-chain verify)', async () => {
      // intact deep chain verifies clean first
      const clean = audit.verify();
      assert.equal(clean.ok, true, JSON.stringify(clean));

      // attacker with DB write (no auditKey) edits a row past the old limit
      const target = db.prepare(
        'SELECT id FROM audit ORDER BY id ASC LIMIT 1 OFFSET 10001'
      ).get();
      assert.ok(target, 'deep row exists');
      db.prepare('UPDATE audit SET detail = ? WHERE id = ?').run('{"pwn":1}', target.id);

      const v = audit.verify();
      assert.equal(v.ok, false,
        `tamper at row ${target.id} (beyond old 10k prefix) must be detected`);
      assert.equal(v.brokenAt, target.id, 'pinpoints the exact row');
    });
  });
});
