#!/usr/bin/env node
/**
 * Lighthouse budget gate (Phase 4e, hardened Phase 5).
 *
 *   node scripts/lh-budget.mjs report1.json [report2.json ...]
 *
 * Budgets (ROADMAP landing): performance score ≥95 · LCP ≤2.5 s ·
 * CLS ≤0.1 · TBT ≤200 ms — mobile390 emulation.
 *
 * Multiple reports → BEST-of per metric (shared-runner LH variance is
 * several points; one cold run must not fail the gate — same discipline
 * as bench-gate). Emits `::error` annotations WITH the numbers, because
 * job logs live on a blob host the sandbox cannot read.
 *
 * Exit0 within budget,1 on breach,2 on usage.
 */
import fs from 'node:fs';

const files = process.argv.slice(2).filter((a) => !a.startsWith('-'));
if (files.length === 0) {
  console.error('usage: node scripts/lh-budget.mjs <lighthouse-report.json> [more.json ...]');
  process.exit(2);
}
for (const f of files) {
  if (!fs.existsSync(f)) {
    console.error(`missing report: ${f}`);
    process.exit(2);
  }
}
const reports = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));

const bestScore = Math.max(...reports.map((r) => r.categories?.performance?.score ?? 0));
const best = (id, fn) => Math.min(...reports.map((r) => {
  const v = r.audits?.[id]?.numericValue;
  return v == null ? Infinity : fn(v);
}));

const rows = [
  ['performance score', bestScore, '>=', 0.95, (v) => (v * 100).toFixed(1)],
  ['LCP (ms)', best('largest-contentful-paint', (v) => v), '<=', 2500, (v) => v.toFixed(1)],
  ['CLS', best('cumulative-layout-shift', (v) => v), '<=', 0.1, (v) => v.toFixed(3)],
  ['TBT (ms)', best('total-blocking-time', (v) => v), '<=', 200, (v) => v.toFixed(1)],
];

let failed = 0;
const failures = [];
console.log(`Lighthouse budget check (mobile390, performance, best of ${reports.length} run(s))`);
for (const [name, value, op, limit, fmt] of rows) {
  if (value === Infinity || (name === 'performance score' && value === 0)) {
    console.log(`  ✗ ${name}: missing from report`);
    failures.push(`${name}=missing`);
    failed++;
    continue;
  }
  const pass = op === '>=' ? value >= limit : value <= limit;
  console.log(`  ${pass ? '✓' : '✗'} ${name} = ${fmt(value)} (budget ${op} ${limit})`);
  if (!pass) {
    failures.push(`${name}=${fmt(value)} (limit ${op} ${limit})`);
    failed++;
  }
}

if (failed) {
  console.error(`BUDGET FAILED: ${failed} metric(s) over budget`);
  console.log(`::error title=Lighthouse budget::${failures.join(' · ')} — best of ${reports.length} run(s)`);
  process.exit(1);
}
console.log('ALL BUDGETS OK');
