/**
 * End-to-end HTTP validate benchmark (simple path) against the REAL app.
 *   node test/bench/http-validate.mjs [N]
 * Measures the full cost: HTTP + JSON + rate limit + precheck + SQLite
 * reads/writes + audit + ECDSA sign. This is the number p95 budgets are
 * made of — micro crypto benches alone cannot show write-path wins.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createHmac, randomBytes } from 'node:crypto';

const N = Number(process.argv[2] || 500);
const CONC = Number(process.argv[3] || 8);
const JSON_OUT = process.argv.includes('--json');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-httpbench-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'x.db');
// every limiter off: the bench issues ~N*2+warmup requests from one IP in
// under a minute — default budgets (global300/min, ip60/min, validate120/min)
// would429 mid-run (BUG-030).
process.env.RATE_LIMIT_IP = '1000000';
process.env.RATE_LIMIT_VALIDATE = '1000000';
process.env.RATE_LIMIT_GLOBAL = '1000000';
process.env.RATE_LIMIT_AUTH = '1000';
process.env.RATE_LIMIT_FED = '1000000';

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');
const ctx = await createApp(loadConfig({ withIdentity: true }));
const server = ctx.app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;

// seed: admin → app → key
const boot = await fetch(`${base}/api/auth/bootstrap`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify({ username: 'bench', password: 'Bench-Pass-9021!' }),
});
const token = (await boot.json()).token;
await fetch(`${base}/api/apps`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, Origin: base },
  body: JSON.stringify({ name: 'Bench App', prefix: 'BEN' }),
});
const gen = await (await fetch(`${base}/api/keys/generate`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, Origin: base },
  body: JSON.stringify({ slug: 'bench-app', expiry: 'lifetime', count: 1 }),
})).json();
const key = gen.created[0].key;
const hwid = randomBytes(32).toString('hex');

const body = JSON.stringify({ slug: 'bench-app', key, hwid });
const headers = { 'Content-Type': 'application/json', Origin: base };

async function one() {
  const t0 = performance.now();
  const res = await fetch(`${base}/api/v1/validate`, { method: 'POST', headers, body });
  const json = await res.json();
  if (res.status !== 200 || json.valid !== true) throw new Error(`validate ${res.status} ${JSON.stringify(json)}`);
  return performance.now() - t0;
}

// warmup (JIT, connection pool, WAL)
for (let i = 0; i < 50; i++) await one();

// sequential
const seq = [];
for (let i = 0; i < N; i++) seq.push(await one());

// concurrent waves of CONC
const par = [];
for (let i = 0; i < N; i += CONC) {
  const wave = [];
  for (let c = 0; c < CONC && i + c < N; c++) wave.push(one());
  par.push(...await Promise.all(wave));
}

const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const fmt = (ms) => `${ms.toFixed(2)}ms`;
const report = (name, arr) => {
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  console.log(`  ${name.padEnd(14)} p50 ${fmt(pct(arr, 50)).padStart(7)}  p95 ${fmt(pct(arr, 95)).padStart(7)}  p99 ${fmt(pct(arr, 99)).padStart(7)}  mean ${fmt(mean).padStart(7)}  (${arr.length} req)`);
};

if (JSON_OUT) {
  const stats = (arr) => ({
    p50: pct(arr, 50),
    p95: pct(arr, 95),
    p99: pct(arr, 99),
    mean: arr.reduce((a, b) => a + b, 0) / arr.length,
    n: arr.length,
  });
  console.log(JSON.stringify({ node: process.version, n: N, conc: CONC, seq: stats(seq), par: stats(par) }));
} else {
  console.log(`\n▶ HTTP validate bench (Node ${process.version}) — N=${N}, conc=${CONC}\n`);
  report('sequential', seq);
  report(`conc ${CONC}`, par);
}

server.close();
ctx.builds?.stop?.();
try { ctx.rateValidate?.stop?.(); } catch { /* optional */ }
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(0);
