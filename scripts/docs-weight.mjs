#!/usr/bin/env node
/**
 * Docs weight budget (Phase 5 — ROADMAP: dist ≤5MB, Pagefind index không phình).
 *
 *   node scripts/docs-weight.mjs docs-site/dist
 *
 * Budgets: dist total ≤5 MB · pagefind dir ≤1.5 MB · search index ≤40 pages
 * (currently9). Exit1 on breach,2 on usage.
 */
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir || !fs.existsSync(dir)) {
  console.error('usage: node scripts/docs-weight.mjs <dist-dir>');
  process.exit(2);
}

const size = (p) => {
  let total = 0;
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    const f = path.join(p, e.name);
    total += e.isDirectory() ? size(f) : fs.statSync(f).size;
  }
  return total;
};

const MB = 1024 * 1024;
const total = size(dir);
const pf = path.join(dir, 'pagefind');
const pfSize = fs.existsSync(pf) ? size(pf) : 0;

let pages = null;
const entry = path.join(pf, 'pagefind-entry.json');
if (fs.existsSync(entry)) {
  const j = JSON.parse(fs.readFileSync(entry, 'utf8'));
  pages = Object.values(j.languages || {}).reduce((a, l) => a + (l.page_count || 0), 0);
}

const checks = [
  ['dist total', total, 5 * MB, '5MB'],
  ['pagefind dir', pfSize, 1.5 * MB, '1.5MB'],
];
let failed = 0;
console.log('Docs weight budget:');
for (const [name, now, limit, label] of checks) {
  const ok = now <= limit;
  if (!ok) failed++;
  console.log(`  ${ok ? '✓' : '✗'} ${name.padEnd(12)} ${(now / MB).toFixed(2)}MB (≤ ${label})`);
}
if (pages != null) {
  const ok = pages <= 40;
  if (!ok) failed++;
  console.log(`  ${ok ? '✓' : '✗'} ${'pagefind pages'.padEnd(12)} ${pages} (≤ 40)`);
}

if (failed) {
  console.error(`DOCS WEIGHT FAILED: ${failed} budget(s) over`);
  console.log(`::error title=Docs weight::${failed} budget(s) over — dist ${(total / MB).toFixed(2)}MB, pagefind ${(pfSize / MB).toFixed(2)}MB, pages ${pages}`);
  process.exit(1);
}
console.log('DOCS WEIGHT OK');
