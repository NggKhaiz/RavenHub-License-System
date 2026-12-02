/**
 * Phase 3 — Reliability & coverage closure.
 *
 * Coverage gaps closed here: logout (0 tests before), node-mode POST /api/sync
 * route, build running-job crash recovery (q.recover at service init).
 *
 * Crash-recovery:
 *   - SIGKILL a live server mid-service → reboot same dir → consistent
 *     (data committed, audit chain verifies, admin still logs in).
 *   - corrupt db file → boot REFUSES (exit 1 + FATAL — fail-closed, never
 *     serves on garbage).
 *
 * Fault injection (uniform errors, never a stack leak, server stays up):
 *   - DB readonly (disk-full class)  → 500 {error:INTERNAL}
 *   - DB locked by second connection (SQLITE_BUSY class) → 500 {error:INTERNAL}
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';

const ROOT = process.cwd();
const ADMIN = { username: 'p3admin', password: 'P3-Pass-77321!' };

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
  s.on('error', reject);
});

async function waitForHealth(port, ms = 15_000) {
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() - t0 > ms) throw new Error(`server :${port} never became healthy`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function bootChild(dataDir, dbPath, extraEnv = {}) {
  const port = await freePort();
  const proc = spawn(process.execPath, ['server/src/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      DB_PATH: dbPath,
      RATE_LIMIT_AUTH: '200',
      RATE_LIMIT_IP: '500',
      RATE_LIMIT_GLOBAL: '5000',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  proc.stdout.on('data', (d) => { logs += d; });
  proc.stderr.on('data', (d) => { logs += d; });
  const exited = new Promise((resolve) => proc.on('exit', (code, signal) => resolve({ code, signal })));
  try {
    await waitForHealth(port);
  } catch (e) {
    try { proc.kill('SIGKILL'); } catch { /* */ }
    throw Object.assign(e, { logs: logs() });
  }
  return {
    port,
    proc,
    logs: () => logs,
    stop: () => { try { proc.kill('SIGTERM'); } catch { /* */ } },
    waitExit: (ms = 8_000) => Promise.race([
      exited,
      new Promise((_, rej) => setTimeout(() => rej(new Error('child did not exit')), ms)),
    ]),
  };
}

const j = (base, method, p, body, token) => fetch(base + p, {
  method,
  headers: {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    Origin: base,
  },
  body: body === undefined ? undefined : JSON.stringify(body),
});

// ── in-process: logout + fault injection ──────────────────────────
describe('Phase 3a — coverage gaps + fault injection', () => {
  let tmp, ctx, server, base, token;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p3-'));
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'x.db');
    process.env.RATE_LIMIT_AUTH = '200';
    process.env.RATE_LIMIT_IP = '500';
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    ctx = await createApp(loadConfig({ withIdentity: true }));
    await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
    base = `http://127.0.0.1:${server.address().port}`;
    const boot = await (await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(ADMIN),
    })).json();
    token = boot.token;
  });

  after(() => {
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_AUTH', 'RATE_LIMIT_IP']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('logout clears the refresh cookie and kills the session', async () => {
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(ADMIN),
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.get('set-cookie') || '';
    const cookie = setCookie.split(';')[0];
    assert.ok(cookie.startsWith('ff_rt='), `login must set ff_rt, got: ${setCookie}`);

    const lo = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json' },
    });
    assert.equal(lo.status, 200);
    const cleared = lo.headers.get('set-cookie') || '';
    assert.match(cleared, /ff_rt=;/, `logout must clear ff_rt, got: ${cleared}`);

    // the OLD refresh cookie must be dead now (revoked server-side)
    const rf = await fetch(`${base}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: base },
    });
    assert.equal(rf.status, 401, 'refresh with a logged-out cookie →401');
  });

  test('fault: DB readonly (disk-full class) → uniform500, no stack, server stays up', async () => {
    ctx.db.exec('PRAGMA query_only = 1');
    try {
      const r = await j(base, 'POST', '/api/apps', { name: 'RO', slug: 'readonly-app' }, token);
      assert.equal(r.status, 500, 'write fault must be a uniform server error');
      const txt = await r.text();
      const body = JSON.parse(txt);
      assert.equal(body.error, 'INTERNAL');
      assert.ok(!/\n\s+at |Error: /.test(txt), `no stack/detail leak: ${txt}`);
      assert.equal((await fetch(`${base}/api/health`)).status, 200, 'server survives the fault');
    } finally {
      ctx.db.exec('PRAGMA query_only = 0');
    }
    // fault gone → same mutation works again
    const ok = await j(base, 'POST', '/api/apps', { name: 'RO2', slug: 'readonly-app-2' }, token);
    assert.equal(ok.status, 200, 'recovers once the fault clears');
  });

  test('fault: DB locked by second connection (SQLITE_BUSY class) → uniform500', async () => {
    const blocker = new Database(process.env.DB_PATH);
    try {
      blocker.exec('PRAGMA busy_timeout = 0');
      blocker.exec('BEGIN EXCLUSIVE');
      ctx.db.exec('PRAGMA busy_timeout = 100'); // fail fast instead of default5s wait
      const r = await j(base, 'POST', '/api/apps', { name: 'Busy', slug: 'busy-app' }, token);
      assert.equal(r.status, 500, 'locked DB must be a uniform server error');
      const txt = await r.text();
      assert.equal(JSON.parse(txt).error, 'INTERNAL');
      assert.ok(!/\n\s+at |Error: /.test(txt), `no stack leak: ${txt}`);
      assert.equal((await fetch(`${base}/api/health`)).status, 200, 'server survives the lock');
    } finally {
      try { blocker.exec('ROLLBACK'); } catch { /* */ }
      blocker.close();
      ctx.db.exec('PRAGMA busy_timeout = 5000');
    }
    const ok = await j(base, 'POST', '/api/apps', { name: 'Busy2', slug: 'busy-app-2' }, token);
    assert.equal(ok.status, 200, 'recovers once the lock is released');
  });
});

// ── child-based: crash, corruption, recovery, node mode ───────────
describe('Phase 3b — crash recovery + fail-closed boot', () => {
  test('SIGKILL mid-service → reboot is consistent (data + chain + login)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p3kill-'));
    const dataDir = path.join(dir, 'data');
    const dbPath = path.join(dir, 'x.db');
    const a = await bootChild(dataDir, dbPath);
    try {
      const tok = (await (await j(`http://127.0.0.1:${a.port}`, 'POST', '/api/auth/bootstrap',
        { username: 'killer', password: 'Killer-Pass-77321!' })).json()).token;
      assert.ok(tok);
      await j(`http://127.0.0.1:${a.port}`, 'POST', '/api/apps', { name: 'Kill App', slug: 'kill-app' }, tok);
      await j(`http://127.0.0.1:${a.port}`, 'POST', '/api/keys/generate',
        { slug: 'kill-app', expiry: 'monthly' }, tok);

      a.proc.kill('SIGKILL');
      const dead = await a.waitExit();
      assert.ok(dead.signal === 'SIGKILL' || dead.code !== 0, 'hard-killed, no graceful path');

      const b = await bootChild(dataDir, dbPath);
      try {
        const bb = `http://127.0.0.1:${b.port}`;
        assert.equal((await fetch(`${bb}/api/health`)).status, 200, 'reboots healthy');
        const login = await j(bb, 'POST', '/api/auth/login',
          { username: 'killer', password: 'Killer-Pass-77321!' });
        assert.equal(login.status, 200, 'admin survives the crash');
        const tok2 = (await login.json()).token;
        const apps = await (await j(bb, 'GET', '/api/apps', undefined, tok2)).json();
        assert.ok(apps.apps.some((x) => x.slug === 'kill-app'), 'committed writes survive');
        const ver = await (await j(bb, 'GET', '/api/audit/verify', undefined, tok2)).json();
        assert.equal(ver.ok, true, 'audit chain intact after SIGKILL');
      } finally { b.stop(); await b.waitExit().catch(() => {}); }
    } finally {
      try { a.proc.kill('SIGKILL'); } catch { /* */ }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('corrupt db file → boot REFUSES (exit1 + FATAL, fail-closed)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p3bad-'));
    const dataDir = path.join(dir, 'data');
    const dbPath = path.join(dir, 'x.db');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(dbPath, cryptoRandom(64 * 1024)); // garbage, not a SQLite file
    const port = await freePort();
    const proc = spawn(process.execPath, ['server/src/index.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        DB_PATH: dbPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    proc.stdout.on('data', (d) => { logs += d; });
    proc.stderr.on('data', (d) => { logs += d; });
    const { code } = await Promise.race([
      new Promise((res) => proc.on('exit', (c) => res({ code: c }))),
      new Promise((_, rej) => setTimeout(() => rej(new Error('corrupt boot did not exit')), 15_000)),
    ]).catch((e) => { try { proc.kill('SIGKILL'); } catch { /* */ } throw e; });
    assert.equal(code, 1, `must exit non-zero, got ${code}; logs: ${logs.slice(0, 400)}`);
    assert.match(logs, /FATAL/, 'fail-closed boot error surfaced');
    // and nothing is listening
    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/health`), 'must not serve');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('build interrupted mid-run (status=running) is re-queued on next boot', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p3run-'));
    const dataDir = path.join(dir, 'data');
    const dbPath = path.join(dir, 'x.db');
    fs.mkdirSync(dataDir, { recursive: true });

    // seed the crash state directly: a job stuck in 'running' (worker died)
    const { openDb, migrate } = await import('../../server/src/db/index.js');
    const seed = await openDb(dbPath);
    migrate(seed);
    seed.prepare(
      "INSERT INTO builds (id, slug, lang, status, error, artifact, src_path, created_at, started_at) VALUES (?,?,?,?,?,?,?,?,?)"
    ).run('crashjob1', 'seeded', 'lua', 'running', '', '', path.join(dir, 'gone.src'), Date.now(), Date.now());
    seed.close();

    const child = await bootChild(dataDir, dbPath);
    try {
      const bb = `http://127.0.0.1:${child.port}`;
      const boot = await (await j(bb, 'POST', '/api/auth/bootstrap', ADMIN)).json();
      const job = await (await j(bb, 'GET', '/api/builds/crashjob1', undefined, boot.token)).json();
      assert.equal(job.status, 'pending', 'running job must return to the queue on boot');
    } finally { child.stop(); await child.waitExit().catch(() => {}); }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('node mode: POST /api/sync is mounted and JWT-gated', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p3sync-'));
    const child = await bootChild(path.join(dir, 'data'), path.join(dir, 'x.db'), {
      MODE: 'node',
      FED_CENTRAL_URL: 'http://127.0.0.1:9', // dead central — route must still behave
      FED_ID: 'fed_testnode',
      FED_SECRET: 'ab'.repeat(32),
      FED_SLUG: 'sync-app',
      SYNC_INTERVAL_MS: '0',
    });
    try {
      const bb = `http://127.0.0.1:${child.port}`;
      const boot = await (await j(bb, 'POST', '/api/auth/bootstrap', ADMIN)).json();
      const noAuth = await fetch(`${bb}/api/sync`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: bb },
      });
      assert.equal(noAuth.status, 401, 'sync route exists and requires JWT');
      const withAuth = await fetch(`${bb}/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${boot.token}`, Origin: bb },
      });
      // dead central → uniform error (or200 if it somehow resolves) — never a crash
      assert.ok([200, 500].includes(withAuth.status), `uniform response, got ${withAuth.status}`);
      const txt = await withAuth.text();
      assert.ok(!/\n\s+at /.test(txt), 'no stack leak from sync failure');
      assert.equal((await fetch(`${bb}/api/health`)).status, 200, 'node stays alive');
    } finally { child.stop(); await child.waitExit().catch(() => {}); }
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

function cryptoRandom(n) {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 197 + 41) % 256; // deterministic garbage
  return b;
}
