/**
 * P7 — deploy artifacts, docs completeness, and load-budget assertions.
 * The load run boots a REAL server in a child process and enforces §2.3:
 * API p95 ≤5ms · build never blocks validate · server RSS ≤120MB steady.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p));

// §2.3 budgets are machine-relative (bench box: strict p95 ≤5ms).
// GitHub's shared runners jitter above5ms (observed flaky red/green on
// identical commits), so on GITHUB_ACTIONS we assert the same correctness
// invariants strictly (bad=0 · RSS · build done) and use a10× latency
// sanity ceiling that still catches event-loop stalls (100ms+).
// Strict budgets remain the local standing gate: npm test / npm run test:load.
// NOTE: use GITHUB_ACTIONS, not CI — dev shells export CI=true without being CI.
const IS_CI = process.env.GITHUB_ACTIONS === 'true';
const P95_BUDGET = IS_CI ? 50 : 5;
const STALL_MAX = IS_CI ? 2000 : 200;

describe('P7 · load budgets (plan §2.3)', () => {
  let res;
  before(async () => {
    const { runLoad } = await import('../load/index.js');
    res = await runLoad({ n: 120, concurrency: 6, p95BudgetMs: P95_BUDGET, stallMaxMs: STALL_MAX });
  });
  after(() => { /* child already shut down by runLoad */ });

  test('all budgets green', () => {
    assert.ok(res.pass, `budget failures: ${JSON.stringify(res.budgets.failures)}`);
  });

  test(`API p95 ≤${P95_BUDGET}ms (health/handshake/validate)`, () => {
    for (const name of ['health', 'handshake', 'validate']) {
      assert.ok(res.phases[name].p95 <= P95_BUDGET, `${name} p95=${res.phases[name].p95}ms > ${P95_BUDGET}ms`);
      assert.equal(res.phases[name].bad, 0, `${name} bad responses`);
    }
  });

  test('build queue never blocks validate (anti-stall p50)', () => {
    const m = res.phases.validateUnderBuild;
    assert.equal(m.bad, 0, 'validate failures under build');
    assert.ok(m.p50 <= P95_BUDGET, `p50=${m.p50}ms > ${P95_BUDGET}ms — event loop looks blocked`);
    assert.ok(m.max < STALL_MAX, `max=${m.max}ms ≥ ${STALL_MAX}ms — near-stall`);
    assert.equal(res.buildStatus, 'done', 'contention build must complete');
  });

  test('server RSS ≤120MB steady-state', () => {
    assert.ok(res.rssMb <= 120, `rss=${res.rssMb}MB`);
  });
});

describe('P7 · deploy artifacts', () => {
  test('Dockerfile: multi-stage, HEALTHCHECK, non-root', () => {
    const d = read('Dockerfile');
    assert.match(d, /FROM node:20-alpine AS runtime/);
    assert.match(d, /HEALTHCHECK/);
    assert.match(d, /USER node/);
    assert.match(d, /api\/health/);
  });

  test('.dockerignore excludes state, tests, legacy', () => {
    const d = read('.dockerignore');
    for (const line of ['node_modules', 'data/', 'test/', 'legacy/', '.env']) {
      assert.ok(d.includes(line), `missing ${line}`);
    }
  });

  test('render.yaml: healthCheckPath + free plan + secret note', () => {
    const y = read('render.yaml');
    assert.match(y, /healthCheckPath: \/api\/health/);
    assert.match(y, /plan: free/);
    assert.match(y, /secrets\.json/);
    assert.doesNotMatch(y, /FF_SECRET/, 'secrets are auto-generated, not env');
  });

  test('docker-compose: volume for data + healthcheck', () => {
    const c = read('docker-compose.yml');
    assert.match(c, /foxforge-data:\/app\/data/);
    assert.match(c, /healthcheck:/);
  });
});

describe('P7 · docs completeness', () => {
  test('SECURITY.md covers threat model, hardening table, deps policy', () => {
    const s = read('SECURITY.md');
    assert.match(s, /Threat model/);
    assert.match(s, /Fail-closed/);
    assert.match(s, /Dependency policy/i);
    assert.match(s, /FFC2/); // lua cache layer documented
    assert.match(s, /HMAC-keyed/); // audit chain
  });

  test('README: FOXFORGE + all phases ✅ + load budget claims', () => {
    const r = read('README.md');
    assert.match(r, /FOXFORGE/);
    assert.doesNotMatch(r, /RavenHub License System/);
    const rows = r.match(/\| P[0-7] \|/g) || [];
    assert.equal(rows.length, 8, 'P0..P7 rows');
    assert.doesNotMatch(r, /⏳/, 'stale phase markers');
    assert.match(r, /p95/);
  });

  test('plan §6 P7 row marked ✅ with real results', () => {
    const p = read('docs/REBUILD-PLAN.md');
    assert.match(p, /\| \*\*P7\*\* ✅ \|/);
    assert.match(p, /KHÔNG ship/); // Zig decision documented (§2.3: bench-gated)
  });

  test('legacy/ removed (history keeps it)', () => {
    assert.ok(!exists('legacy'), 'legacy must be gone at phase end');
  });

  test('test:pen points at existing files', () => {
    const pkg = JSON.parse(read('package.json'));
    const cmd = pkg.scripts['test:pen'];
    const files = cmd.match(/test\/\S+\.js/g) || [];
    assert.ok(files.length >= 2, 'pen script must run suites');
    for (const f of files) assert.ok(exists(f), `${f} missing`);
  });

  test('.env.example covers federation + build vars (real names)', () => {
    const e = read('.env.example');
    for (const v of ['FED_CENTRAL_URL', 'FED_SECRET', 'SYNC_INTERVAL_MS',
      'BUILD_QUEUE_MAX', 'BUILD_WORKER_IDLE_MS', 'BUILD_SOURCE_MAX',
      'RATE_LIMIT_FED']) {
      assert.ok(e.includes(v), `missing ${v}`);
    }
    assert.doesNotMatch(e, /BUILD_QUEUE_CONCURRENCY/, 'removed knob');
    assert.doesNotMatch(e, /ravenhub/i, 'no stale branding');
  });
});
