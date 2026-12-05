/**
 * Phase 5 — performance regression gate, query-plan half.
 *
 * Roadmap §Phase5: `EXPLAIN QUERY PLAN` on every hot query (validate /
 * stats / audit) → assert the planner uses an INDEX, never a sequential
 * table scan or temp b-tree sort. Guards:
 *   - the two Phase5 indexes (idx_audit_action_ts, idx_licenses_status_expiry)
 *   - the implicit UNIQUE indexes (apps.slug, licenses.app_id+key)
 *   - PK-ordered audit tail (no sort)
 * Plus a drift guard: each asserted SQL must still exist verbatim in the
 * service source, so a query rewrite re-fails this test instead of
 * silently unchecking the plan.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p5-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'x.db');
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500';
process.env.RATE_LIMIT_VALIDATE = '100000';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('Phase5 — EXPLAIN QUERY PLAN (hot paths)', () => {
  let ctx;

  before(async () => {
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    ctx = await createApp(loadConfig({ withIdentity: true }));
  });

  after(() => {
    ctx?.builds?.stop?.();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_GLOBAL', 'RATE_LIMIT_IP', 'RATE_LIMIT_AUTH', 'RATE_LIMIT_VALIDATE']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const plan = (sql, ...params) =>
    ctx.db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...params)
      .map((r) => r.detail)
      .join(' | ');

  test('validate hot path: licenseByKey + appBySlug use UNIQUE indexes', () => {
    const lic = plan('SELECT * FROM licenses WHERE app_id = ? AND key = ?', 1, 'FOX-x');
    assert.match(lic, /SEARCH licenses USING (COVERING )?INDEX/i, `licenseByKey plan: ${lic}`);
    assert.doesNotMatch(lic, /SCAN licenses/i, `licenseByKey must not scan: ${lic}`);

    const app = plan('SELECT * FROM apps WHERE slug = ?', 'bench-app');
    assert.match(app, /SEARCH apps USING (COVERING )?INDEX/i, `appBySlug plan: ${app}`);
    assert.doesNotMatch(app, /SCAN apps/i, `appBySlug must not scan: ${app}`);
  });

  test('stats hot path: validations24h uses idx_audit_ts_action (was full scan)', () => {
    const p = plan(
      "SELECT COUNT(*) n FROM audit WHERE action LIKE 'license.validate%' AND ts > ?",
      Date.now() - 86_400_000,
    );
    assert.match(p, /SEARCH audit USING (COVERING )?INDEX idx_audit_ts_action/i, `metrics plan: ${p}`);
    assert.doesNotMatch(p, /SCAN audit/i, `metrics must not scan audit: ${p}`);
  });

  test('stats hot path: countActive uses idx_licenses_status_expiry (was full scan)', () => {
    const p = plan("SELECT COUNT(*) AS n FROM licenses WHERE status='active' AND expires_at > ?", Date.now());
    assert.match(p, /SEARCH licenses USING (COVERING )?INDEX idx_licenses_status_expiry/i, `countActive plan: ${p}`);
    assert.doesNotMatch(p, /SCAN licenses/i, `countActive must not scan: ${p}`);
  });

  test('audit tail: recent list is PK-ordered, no temp b-tree sort', () => {
    const p = plan('SELECT * FROM audit ORDER BY id DESC LIMIT ?', 100);
    assert.doesNotMatch(p, /TEMP B-TREE/i, `audit tail must not sort: ${p}`);
    // PK order: either an explicit integer-PK search or a backward rowid scan
    assert.match(p, /INTEGER PRIMARY KEY|SCAN audit/i, `audit tail plan: ${p}`);
    assert.doesNotMatch(p, /USING INDEX idx_/i, `audit tail should ride the PK, not a secondary index: ${p}`);
  });

  test('drift guard: asserted SQL still exists verbatim in the services', () => {
    const licenseSrc = fs.readFileSync(path.join(ROOT, 'server/src/services/license.js'), 'utf8');
    const metricsSrc = fs.readFileSync(path.join(ROOT, 'server/src/services/metrics.js'), 'utf8');
    assert.ok(licenseSrc.includes('FROM licenses WHERE app_id = ? AND key = ?'), 'licenseByKey SQL drifted');
    assert.ok(licenseSrc.includes('FROM apps WHERE slug = ?'), 'appBySlug SQL drifted');
    assert.ok(metricsSrc.includes("action LIKE 'license.validate%' AND ts > ?"), 'metrics SQL drifted');
    assert.ok(licenseSrc.includes("FROM licenses WHERE status='active' AND expires_at > ?"), 'countActive SQL drifted');
  });
});
