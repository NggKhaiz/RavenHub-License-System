/**
 * Backup / Restore — free-plan survival kit (Render ephemeral FS).
 *
 * Free instances ERASE the whole filesystem on every redeploy. This pair
 * makes that recoverable:
 *   GET  /api/backup  → consistent snapshot bundle (db gzip+sha256,
 *                       sealed secrets.json, .ffmaster, build artifacts)
 *   POST /api/restore → validate EVERYTHING (checksums, AEAD secrets pair,
 *                       schema migrate, audit chain ↔ jwtSecret binding),
 *                       atomic swap, then exit so Render restarts the
 *                       process on the restored data.
 *
 * The roundtrip test replays the real free-plan flow across CHILD server
 * processes: instance A (data) → redeploy to a FRESH empty dir → restore →
 * process exits → instance B boots with A's admin, keys and intact audit
 * chain.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import net from 'node:net';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';

const ROOT = process.cwd();
const ADMIN = { username: 'bkpadmin', password: 'Backup-Pass-77321!' };

const gzipB64 = (buf) => zlib.gzipSync(buf).toString('base64');
const ungz = (b64) => zlib.gunzipSync(Buffer.from(b64, 'base64'));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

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

/** Boot a real server child; returns {port, stop, waitExit, proc}. */
async function bootChild(dataDir, dbPath) {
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  proc.stdout.on('data', (d) => { logs += d; });
  proc.stderr.on('data', (d) => { logs += d; });
  const exited = new Promise((resolve) => proc.on('exit', (code) => resolve(code)));
  try {
    await waitForHealth(port);
  } catch (e) {
    try { proc.kill('SIGKILL'); } catch { /* */ }
    throw e;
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

const j = (port, method, p, body, token) => fetch(`http://127.0.0.1:${port}${p}`, {
  method,
  headers: {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    Origin: `http://127.0.0.1:${port}`,
  },
  body: body === undefined ? undefined : JSON.stringify(body),
});

describe('Backup / restore (free-plan survival)', () => {
  let tmp, server, base, token;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-bkp-'));
    const dataDir = path.join(tmp, 'data');
    const dbPath = path.join(tmp, 'x.db');
    process.env.DATA_DIR = dataDir;
    process.env.DB_PATH = dbPath;
    process.env.RATE_LIMIT_AUTH = '200';
    process.env.RATE_LIMIT_IP = '500';
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    const ctx = await createApp(loadConfig({ withIdentity: true }));
    await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
    base = `http://127.0.0.1:${server.address().port}`;
    const boot = await (await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(ADMIN),
    })).json();
    token = boot.token;
    const app = await j(server.address().port, 'POST', '/api/apps', { name: 'BKP App', slug: 'bkp-app' }, token);
    assert.equal(app.status, 200);
  });

  after(() => {
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_AUTH', 'RATE_LIMIT_IP']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const port = () => server.address().port;

  // ── backup ──────────────────────────────────────────────────────
  test('GET /api/backup returns a verifiable snapshot bundle', async () => {
    const res = await j(port(), 'GET', '/api/backup', undefined, token);
    assert.equal(res.status, 200, await res.clone().text());
    const bundle = await res.json();
    assert.equal(bundle.v, 1);
    assert.equal(bundle.app, 'foxforge');
    for (const f of ['db', 'secrets', 'master']) {
      assert.ok(bundle.files?.[f], `bundle has ${f}`);
      const raw = ungz(bundle.files[f].b64);
      assert.equal(sha256(raw), bundle.files[f].sha256, `${f} checksum`);
      assert.equal(raw.length, bundle.files[f].size, `${f} size`);
    }
    // the db component is a real, consistent snapshot with core tables
    const dbRaw = ungz(bundle.files.db.b64);
    const p = path.join(tmp, 'verify.db');
    fs.writeFileSync(p, dbRaw);
    const db = new Database(p, { readonly: true });
    try {
      const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
      for (const t of ['admins', 'apps', 'licenses', 'audit']) assert.ok(names.includes(t), `table ${t}`);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM admins').get().n, 1, 'admin present in snapshot');
    } finally { db.close(); fs.unlinkSync(p); }
    // sealed secrets pair travels together
    const sec = JSON.parse(ungz(bundle.files.secrets.b64).toString('utf8'));
    assert.equal(sec.v, 2, 'secrets are the AEAD box (v2)');
  });

  test('GET /api/backup requires JWT', async () => {
    const res = await fetch(`${base}/api/backup`);
    assert.equal(res.status, 401);
  });

  // ── restore validation (in-process: failures must NOT exit) ─────
  test('tampered db component → 400, no swap, server stays alive', async () => {
    const b = await (await j(port(), 'GET', '/api/backup', undefined, token)).json();
    b.files.db.sha256 = 'f'.repeat(64); // checksum mismatch
    const r = await j(port(), 'POST', '/api/restore', { bundle: b }, token);
    assert.equal(r.status, 400, await r.clone().text());
    const err = (await r.json()).error;
    assert.ok(['INVALID_FORMAT', 'INVALID_ARGUMENT', 'RESTORE_INVALID'].includes(err), `got ${err}`);
    // still alive + untouched
    const h = await fetch(`${base}/api/health`);
    assert.equal(h.status, 200, 'server survived the failed restore');
  });

  test('bundle missing .ffmaster → 400 (pair must travel together)', async () => {
    const b = await (await j(port(), 'GET', '/api/backup', undefined, token)).json();
    delete b.files.master;
    const r = await j(port(), 'POST', '/api/restore', { bundle: b }, token);
    assert.equal(r.status, 400, await r.clone().text());
  });

  test('cross-pairing db from A with secrets from B → 400 (chain binding)', async () => {
    const b = await (await j(port(), 'GET', '/api/backup', undefined, token)).json();
    // rebuild secrets+master as a FRESH foreign pair (valid pair, wrong instance)
    const foreignDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-foreign-'));
    const { loadConfig } = await import('../../server/src/config.js');
    process.env.DATA_DIR = path.join(foreignDir, 'data');
    loadConfig({ withIdentity: true }); // seals a new secrets pair on disk
    const fSec = fs.readFileSync(path.join(process.env.DATA_DIR, 'secrets.json'));
    const fMas = fs.readFileSync(path.join(process.env.DATA_DIR, '.ffmaster'));
    process.env.DATA_DIR = path.join(tmp, 'data'); // restore original env
    b.files.secrets = { b64: gzipB64(fSec), sha256: sha256(fSec), size: fSec.length };
    b.files.master = { b64: gzipB64(fMas), sha256: sha256(fMas), size: fMas.length };
    const r = await j(port(), 'POST', '/api/restore', { bundle: b }, token);
    assert.equal(r.status, 400, `foreign secrets must be rejected, got ${r.status}`);
    fs.rmSync(foreignDir, { recursive: true, force: true });
  });

  test('malformed JSON body → 400 (not a leaked 500)', async () => {
    const res = await fetch(`${base}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, Origin: base },
      body: '{"broken',
    });
    assert.equal(res.status, 400, `expected 400 for unparseable body, got ${res.status}`);
    assert.equal((await res.json()).error, 'INVALID_FORMAT');
  });

  // ── BUG-034 — path traversal via restore component name ─────────
  test('builds/../../../evil component → 400, never written outside dataDir (BUG-034)', async () => {
    const b = await (await j(port(), 'GET', '/api/backup', undefined, token)).json();
    const raw = Buffer.from('escape-attempt');
    // regex-only validation accepted ".." segments ([A-Za-z0-9._-]+ matches
    // "..") → staging wrote path.join(.restore-tmp, name) escaped dataDir.
    b.files = {
      'builds/../../../evil.txt': { b64: gzipB64(raw), sha256: sha256(raw), size: raw.length },
      ...b.files,
    };
    const r = await j(port(), 'POST', '/api/restore', { bundle: b }, token);
    assert.equal(r.status, 400, await r.clone().text());
    assert.equal((await r.json()).error, 'INVALID_FORMAT');
    assert.ok(!fs.existsSync(path.join(tmp, 'evil.txt')),
      'traversal payload must never land outside dataDir');
    const h = await fetch(`${base}/api/health`);
    assert.equal(h.status, 200, 'server survived the rejected restore');
  });

  // ── full free-plan roundtrip across child processes ─────────────
  test('roundtrip: fresh instance restores bundle, exits, reboots intact', async () => {
    let a, b, c;
    try {
    // ── instance A: real data ──
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-rtA-'));
    a = await bootChild(path.join(dirA, 'data'), path.join(dirA, 'x.db'));
    const tokA = (await (await j(a.port, 'POST', '/api/auth/bootstrap',
      { username: 'alice', password: 'Alice-Pass-77321!' })).json()).token;
    assert.ok(tokA, 'instance A bootstrapped');
    await j(a.port, 'POST', '/api/apps', { name: 'RT App', slug: 'rt-app' }, tokA);
    await j(a.port, 'POST', '/api/keys/generate', { slug: 'rt-app', expiry: 'monthly' }, tokA);
    const bundle = await (await j(a.port, 'GET', '/api/backup', undefined, tokA)).json();
    assert.equal(bundle.v, 1);
    a.stop();
    await a.waitExit();

    // ── redeploy simulation: FRESH empty instance B (free plan) ──
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-rtB-'));
    b = await bootChild(path.join(dirB, 'data'), path.join(dirB, 'x.db'));
    const tokB = (await (await j(b.port, 'POST', '/api/auth/bootstrap',
      { username: 'bob', password: 'Bob-Pass-77321!' })).json()).token;
    assert.ok(tokB, 'fresh instance bootstrapped (data about to be replaced)');

    // ── restore into B → swap + process exits (Render restarts it) ──
    const r = await j(b.port, 'POST', '/api/restore', { bundle }, tokB);
    assert.equal(r.status, 200, await r.clone().text());
    const rj = await r.json();
    assert.equal(rj.ok, true);
    assert.equal(rj.restarting, true);
    const code = await b.waitExit();
    assert.equal(code, 0, `restored process must exit cleanly, got ${code}`);

    // ── boot C on the SAME dir → A's world is back ──
    c = await bootChild(path.join(dirB, 'data'), path.join(dirB, 'x.db'));
    const login = await j(c.port, 'POST', '/api/auth/login',
      { username: 'alice', password: 'Alice-Pass-77321!' });
    assert.equal(login.status, 200, 'original admin + password work (jwtSecret restored)');
    const tokC = (await login.json()).token;
    const apps = await (await j(c.port, 'GET', '/api/apps', undefined, tokC)).json();
    assert.ok(apps.apps.some((x) => x.slug === 'rt-app'), 'apps restored');
    const ver = await (await j(c.port, 'GET', '/api/audit/verify', undefined, tokC)).json();
    assert.equal(ver.ok, true, `audit chain intact with restored jwtSecret (checked=${ver.checked})`);
    const h = await j(c.port, 'POST', '/api/auth/login',
      { username: 'bob', password: 'Bob-Pass-77321!' });
    assert.equal(h.status, 401, 'fresh-instance admin is gone (bundle replaced it)');
    } finally {
      // never leak children — a live child keeps the test runner alive forever
      for (const p of [a, b, c]) { try { p?.proc?.kill('SIGKILL'); } catch { /* */ } }
    }
  });
});
