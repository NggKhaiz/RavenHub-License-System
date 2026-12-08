/**
 * Activate-1k benchmark (plan D / DoD: activate p50 <20ms).
 *
 * One "activation" = the FULL FF1 handshake against the real app:
 *   init (server ECDH + transcript sign) → client ECDH/HKDF/AEAD seal →
 *   verify (open, precheck, device binding, nonce insert, ECDSA sign,
 *   AEAD seal) → client opens the grant.
 *
 *   node test/bench/activate.mjs [N=1000] [--json] [--budget=20]
 *
 * Exits 1 when best-run p50 exceeds the budget (CI gate); --json prints one
 * machine-readable line to stdout (structured server logs go to stderr).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
const N = Number(args.find((a) => /^\d+$/.test(a)) || 1000);
const JSON_OUT = args.includes('--json');
const BUDGET = Number((args.find((a) => a.startsWith('--budget=')) || '--budget=20').split('=')[1]);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-actbench-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'x.db');
process.env.RATE_LIMIT_IP = '1000000';
process.env.RATE_LIMIT_VALIDATE = '1000000';
process.env.RATE_LIMIT_GLOBAL = '1000000';
process.env.RATE_LIMIT_AUTH = '1000';
process.env.RATE_LIMIT_FED = '1000000';

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');
const { generateEphemeral } = await import('../../packages/core/src/ecdh.js');
const { seal, open } = await import('../../packages/core/src/aead.js');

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
const appRes = await (await fetch(`${base}/api/apps`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, Origin: base },
  body: JSON.stringify({ name: 'Activate Bench', prefix: 'ACT' }),
})).json();
const slug = appRes.slug;
if (!slug) throw new Error('app create failed: ' + JSON.stringify(appRes));
const gen = await (await fetch(`${base}/api/keys/generate`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, Origin: base },
  body: JSON.stringify({ slug, expiry: 'lifetime', count: 1 }),
})).json();
if (!gen.created?.[0]?.key) throw new Error('key gen failed: ' + JSON.stringify(gen));
const key = gen.created[0].key;
const hwid = randomBytes(32).toString('hex'); // one device, repeat-bind path

async function activate() {
  const t0 = performance.now();
  const clientPub = generateEphemeral();
  const initRes = await fetch(`${base}/api/v1/handshake/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ v: 1, slug, clientPub: clientPub.publicKeyB64 }),
  });
  const init = await initRes.json();
  if (!initRes.ok || !init.nonce) throw new Error(`init ${initRes.status} ${JSON.stringify(init)}`);
  const { nonce, serverPub } = init;

  const kC2S = clientPub.derive(serverPub, nonce, `FF1|dir|c2s|${slug}`);
  const kS2C = clientPub.derive(serverPub, nonce, `FF1|dir|s2c|${slug}`);
  const box = seal(kC2S, JSON.stringify({ key, hwid }), `FF1|${nonce}|c2s`);

  const verRes = await fetch(`${base}/api/v1/handshake/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ v: 1, nonce, box }),
  });
  const ver = await verRes.json();
  if (!verRes.ok || !ver.box) throw new Error(`verify ${verRes.status} ${JSON.stringify(ver)}`);
  const env = JSON.parse(open(kS2C, ver.box, `FF1|${nonce}|s2c`).toString('utf8'));
  // envelope shape: {v, kid, p, d: canonical-json, s} — d is the signed payload string
  const grant = typeof env.d === 'string' ? JSON.parse(env.d) : env.payload;
  if (grant?.key !== key) throw new Error('grant mismatch: ' + JSON.stringify(env).slice(0, 120));
  return performance.now() - t0;
}

// warmup: JIT, WAL, statement cache, engine warmup
for (let i = 0; i < 30; i++) await activate();

const samples = [];
for (let i = 0; i < N; i++) samples.push(await activate());

const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const p50 = pct(samples, 50);
const p95 = pct(samples, 95);
const p99 = pct(samples, 99);
const mean = samples.reduce((a, b) => a + b, 0) / samples.length;

if (JSON_OUT) {
  console.log(JSON.stringify({
    node: process.version, n: N, budgetMs: BUDGET,
    activate: { p50, p95, p99, mean, n: samples.length },
  }));
} else {
  console.log(`\n▶ Activate bench (full FF1 handshake, Node ${process.version}) — N=${N}\n`);
  console.log(`  p50 ${p50.toFixed(2)}ms  p95 ${p95.toFixed(2)}ms  p99 ${p99.toFixed(2)}ms  mean ${mean.toFixed(2)}ms  (budget p50 <${BUDGET}ms)\n`);
}

server.close();
ctx.builds?.stop?.();
try { ctx.rateValidate?.stop?.(); } catch { /* optional */ }
fs.rmSync(tmp, { recursive: true, force: true });

if (p50 > BUDGET) {
  console.error(`ACTIVATE BUDGET EXCEEDED: p50 ${p50.toFixed(2)}ms > ${BUDGET}ms`);
  process.exit(1);
}
process.exit(0);
