#!/usr/bin/env node
/**
 * Lighthouse budget gate (Phase 4e).
 *
 *   node scripts/lh-budget.mjs lighthouse.json
 *
 * Asserts the ROADMAP landing budgets:
 *   - performance score ≥ 95 (mobile,390 px viewport)
 *   - LCP ≤2.5 s · CLS ≤0.1 · TBT ≤200 ms (the score's core web vitals)
 *
 * Prints the full metric table either way; exits1 on any breach.
 */
import fs from 'node:fs';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('usage: node scripts/lh-budget.mjs <lighthouse-report.json>');
  process.exit(2);
}

const report = JSON.parse(fs.readFileSync(file, 'utf8'));
const score = report.categories?.performance?.score;
const audits = report.audits || {};
const m = (id) => audits[id]?.numericValue;

const budgets = [
  ['performance score', score, '>=', 0.95, (v) => v != null],
  ['LCP (ms)', m('largest-contentful-paint'), '<=', 2500, (v) => v != null],
  ['CLS', m('cumulative-layout-shift'), '<=', 0.1, (v) => v != null],
  ['TBT (ms)', m('total-blocking-time'), '<=', 200, (v) => v != null],
];

let failed = 0;
console.log('Lighthouse budget check (mobile390, performance category)');
for (const [name, value, op, limit, ok] of budgets) {
  if (!ok(value)) {
    console.log(`  ✗ ${name}: missing from report`);
    failed++;
    continue;
  }
  const pass = op === '>=' ? value >= limit : value <= limit;
  const shown = name === 'performance score' ? (value * 100).toFixed(1) : Number(value).toFixed(name === 'CLS' ? 3 : 1);
  console.log(`  ${pass ? '✓' : '✗'} ${name} = ${shown} (budget ${op} ${limit})`);
  if (!pass) failed++;
}

if (failed) {
  console.error(`BUDGET FAILED: ${failed} metric(s) over budget`);
  process.exit(1);
}
console.log('ALL BUDGETS OK');
