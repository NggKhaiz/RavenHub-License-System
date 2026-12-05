/**
 * FOXFORGE soak — one long-lived server under continuous mixed load.
 * Plan §Phase3: "load30 phút, RSS trend phẳng, không leak".
 *
 * What it proves that the short load test cannot:
 *   · RSS stays FLAT over time (first-third avg ≈ last-third avg) — no leak
 *   · zero bad responses across the whole window (no slow degradation)
 *   · builds keep churning (queue + worker threads don't accumulate)
 *   · budgets hold at the END of the window, not just at boot
 *
 * CLI:  node test/load/soak.js [minutes=30] [n=150]
 * Exit: 0 = trend flat + budgets held · 1 = leak/budget failure
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import http from 'node:http';

const PASSWORD = 'FoxForge!2026#soak';
const RSS_BUDGET_MB = 240; // churn ceiling (Render free512MB); §2.3120MB stays in test:load
const GROWTH_LIMIT = 1.15; // last-third avg ≤ first-third avg × 1.15

const minutes = Number(process.argv[2]) || 30;
const n = Number(process.argv[3]) || 150;
const until = Date.now() + minutes * 60_000;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-soak-'));
const child = fork(new URL('./server.js', import.meta.url), [], {
  env: { ...process.env, LOAD_TMP: tmp, BUILD_WORKER_IDLE_MS: '1500' },
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  execArgv: ['--expose-gc', '--max-semi-space-size=2', '--max-old-space-size=64'],
});
let childErr = '';
child.stderr.on('data', (d) => { childErr += d; });

const base = await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('server start timeout: ' + childErr)), 15_000);
  child.on('message', (m) => {
    if (m?.ready) { clearTimeout(t); resolve(`http://127.0.0.1:${m.ready}`); }
  });
  child.on('exit', (code) => reject(new Error(`server exited ${code}: ${childErr}`)));
});

const agent = new http.Agent({ keepAlive: true, maxSockets: 8, maxFreeSockets: 8 });
function req(method, u, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(base + u);
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({
      hostname: url.hostname, port: url.port, path: url.pathname, method, agent,
      headers: {
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...headers,
      },
    }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { buf += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(buf); } catch { /* non-json */ }
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const rss = () => new Promise((resolve) => {
  child.once('message', (m) => resolve(m.rss / 1048576));
  child.send({ cmd: 'rss' });
});

const boot = await (await req('POST', '/api/auth/bootstrap', { username: 'soak', password: PASSWORD })).json;
const token = boot.token;
await req('POST', '/api/apps', { name: 'Soak', slug: 'soakapp', prefix: 'SK' }, { Authorization: `Bearer ${token}` });
const keys = (await req('POST', '/api/keys/generate', { slug: 'soakapp', expiry: 'lifetime', count: 1 }, { Authorization: `Bearer ${token}` })).json;
const key = keys.created[0].key;
const hwid = 'bb'.repeat(32);
const clientPub = Buffer.alloc(64, 9).toString('base64');

let bad = 0;
let total = 0;
let builds = 0;
const samples = []; // {t, rssMb}

async function wave(kind, count) {
  for (let i = 0; i < count; i++) {
    let ok = false;
    try {
      if (kind === 'health') ok = (await req('GET', '/api/health')).status === 200;
      else if (kind === 'handshake') {
        const r = await req('POST', '/api/v1/handshake/init', { v: 1, slug: 'soakapp', clientPub });
        ok = r.status === 200 && !!r.json?.nonce;
      } else {
        const r = await req('POST', '/api/v1/validate', { slug: 'soakapp', key, hwid });
        ok = r.status === 200 && r.json?.valid === true;
      }
    } catch { ok = false; }
    total++;
    if (!ok) bad++;
  }
}

const t0 = Date.now();
let cycle = 0;
while (Date.now() < until) {
  cycle++;
  await wave('health', Math.ceil(n / 3));
  await wave('handshake', Math.ceil(n / 3));
  await wave('validate', Math.ceil(n / 3));

  // churn the build queue every cycle (worker threads + artifacts accumulate
  // only if something leaks)
  if (cycle % 2 === 0) {
    const b = await req('POST', '/api/builds',
      { slug: 'soakapp', lang: 'js', source: `console.log("soak${cycle}");\n` },
      { Authorization: `Bearer ${token}` });
    if (b.status === 201 || b.status === 200) {
      builds++;
      for (let i = 0; i < 400; i++) {
        const st = (await req('GET', `/api/builds/${b.json.id}`, undefined, { Authorization: `Bearer ${token}` })).json;
        if (st?.status === 'done' || st?.status === 'failed') break;
        await new Promise((r) => setTimeout(r, 25));
      }
    }
  }

  samples.push({ t: Date.now() - t0, rssMb: +(await rss()).toFixed(1) });
  process.stdout.write(`\r  [soak ${minutes}m] cycle ${cycle} · ${samples.length} samples · rss ${samples.at(-1).rssMb}MB · bad ${bad}/${total}   `);
}

// ── verdict ───────────────────────────────────────────────────────
// Two-phase RSS model (verified empirically): a warm-up ramp (worker engine
// isolate loads on the first builds, sqlite page cache fills) then a PLATEAU.
// The leak metric must therefore compare STEADY-STATE thirds — the short
// load test's §2.3 budget (120MB, no-build) stays enforced there; here the
// anti-leak ceiling is higher because the worker stays warm under churn.
const avg = (arr) => arr.reduce((s, x) => s + x.rssMb, 0) / arr.length;
const cut = Math.floor(samples.length * 0.35); // skip the warm-up ramp
const steady = samples.slice(Math.max(1, cut));
const third = Math.max(1, Math.floor(steady.length / 3));
const steadyFirstAvg = avg(steady.slice(0, third));
const steadyLastAvg = avg(steady.slice(-third));
const steadyMax = Math.max(...steady.map((s) => s.rssMb));
const growth = steadyLastAvg / steadyFirstAvg;

console.log(`\n\n▶ FOXFORGE soak — ${minutes} min · ${samples.length} RSS samples · ${total} requests · ${builds} builds`);
console.log(`  warm-up ramp: ${samples[0].rssMb}MB → ${samples[Math.max(0, cut - 1)].rssMb}MB (excluded from trend)`);
console.log(`  steady RSS: first-third ${steadyFirstAvg.toFixed(1)}MB · last-third ${steadyLastAvg.toFixed(1)}MB · max ${steadyMax}MB`);
console.log(`  steady growth ×${growth.toFixed(3)} (limit ×${GROWTH_LIMIT}) · bad responses: ${bad}/${total}`);

const failures = [];
if (steadyMax > RSS_BUDGET_MB) failures.push(`steady max RSS ${steadyMax}MB > ${RSS_BUDGET_MB}MB`);
if (growth > GROWTH_LIMIT) failures.push(`steady RSS grew ×${growth.toFixed(3)} > ×${GROWTH_LIMIT} (leak)`);
if (bad > 0) failures.push(`${bad} bad responses during soak`);

try { child.send({ cmd: 'shutdown' }); } catch { /* */ }
setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* */ } }, 500).unref?.();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }

if (failures.length) {
  console.log('  ❌ SOAK FAILURES:');
  for (const f of failures) console.log(`    - ${f}`);
  process.exit(1);
}
console.log('  ✅ SOAK PASS — RSS flat, zero bad, budgets held');
process.exit(0);
