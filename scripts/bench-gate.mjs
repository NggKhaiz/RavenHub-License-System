#!/usr/bin/env node
/**
 * Bench regression gate (Phase 5).
 *
 *   node scripts/bench-gate.mjs bench1.json [bench2.json ...]
 *
 * Each JSON comes from `node test/bench/http-validate.mjs N C --json`.
 * Takes the BEST (min) p50 across runs per metric — a cold first run must
 * not fail the gate — then compares against test/bench/baseline.json:
 *
 *   fail if seqP50      > gate.seqP50      × (1 + tolerance)
 *   fail if conc8P50    > gate.conc8P50    × (1 + tolerance)
 *
 * Prints a table (and a GitHub step summary when $GITHUB_STEP_SUMMARY is
 * set). Exit0 within budget,1 on regression,2 on usage.
 */
import fs from 'node:fs';

const files = process.argv.slice(2).filter((a) => !a.startsWith('-'));
if (files.length === 0) {
  console.error('usage: node scripts/bench-gate.mjs <bench.json> [more.json ...]');
  process.exit(2);
}
const baseline = JSON.parse(fs.readFileSync(new URL('../test/bench/baseline.json', import.meta.url), 'utf8'));
const { gate, reference, currentSandbox } = baseline;
const tol = gate.tolerance ?? 0.15;

const runs = files.map((f) => {
  if (!fs.existsSync(f)) {
    console.error(`missing bench file: ${f}`);
    process.exit(2);
  }
  return JSON.parse(fs.readFileSync(f, 'utf8'));
});

const best = (pick) => Math.min(...runs.map(pick));
const seqP50 = best((r) => r.seq.p50);
const concP50 = best((r) => r.par.p50);
const seqMean = best((r) => r.seq.mean);
const concMean = best((r) => r.par.mean);

const limit = (v) => v * (1 + tol);
const rows = [
  ['seq p50', seqP50, gate.seqP50, 'ms'],
  ['conc p50', concP50, gate.conc8P50, 'ms'],
  ['seq mean', seqMean, null, 'ms'],
  ['conc mean', concMean, null, 'ms'],
];

let failed = 0;
let md = `### Bench (http-validate, ${runs.length} run(s), best-of)\n\n| metric | now | gate | limit (×${1 + tol}) | status |\n|---|---|---|---|---|\n`;
for (const [name, now, g, unit] of rows) {
  if (g == null) {
    md += `| ${name} | ${now.toFixed(2)}${unit} | — | — | info |\n`;
    console.log(`  · ${name.padEnd(10)} ${now.toFixed(2)}${unit}`);
    continue;
  }
  const ok = now <= limit(g);
  if (!ok) failed++;
  md += `| ${name} | ${now.toFixed(2)}${unit} | ${g}${unit} | ${limit(g).toFixed(2)}${unit} | ${ok ? '✅' : '❌'} |\n`;
  console.log(`  ${ok ? '✓' : '✗'} ${name.padEnd(10)} ${now.toFixed(2)}${unit}  (gate ${g} → ${limit(g).toFixed(2)})`);
}
md += `\nreference fa32f1b: seq ${reference.seqP50}ms · conc8 ${reference.conc8P50}ms · gate host: \`${gate.host}\` · sandbox trend: seq ${currentSandbox.seqP50} / conc8 ${currentSandbox.conc8P50}ms\n`;
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');

if (failed) {
  console.error(`BENCH REGRESSION: ${failed} metric(s) over gate (host=${gate.host})`);
  // annotation for the check-runs API fallback (logs/egress flaky in sandbox)
  console.log(`::error title=Bench regression::${failed} metric(s) over gate on host=${gate.host} — seq p50 ${seqP50.toFixed(2)}ms vs ${gate.seqP50}, conc p50 ${concP50.toFixed(2)}ms vs ${gate.conc8P50}`);
  process.exit(1);
}
console.log('BENCH OK — no regression vs baseline');
