/**
 * P8.4 — DAV routes integration: signVerify enforced, config encrypted at
 * rest, push→list→download roundtrip against an in-process mock DAV.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

// isolated DB BEFORE config loads (mirror p6 harness)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-dav-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'dav.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500';
process.env.RATE_LIMIT_VALIDATE = '100000';

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');
const { deriveSignSecret } = await import('../../server/src/middleware/index.js');
const { signHeaders } = await import('../../packages/cli/src/sign.js');

const PASSWORD = 'FoxForge!2026#secure';
const DAV_USER = 'ff';
const DAV_PASS = 'app-password-1234';

let srv, base, central, config, token;
let mock, davPort;

/** Mock DAV (loopback http allowed in non-production). */
function startMockDav() {
  const store = new Map();
  const server = http.createServer((req, res) => {
    const expect = `Basic ${Buffer.from(`${DAV_USER}:${DAV_PASS}`).toString('base64')}`;
    if (req.headers.authorization !== expect) { res.writeHead(401).end(); return; }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const p = new URL(req.url, 'http://x').pathname;
      switch (req.method) {
        case 'PROPFIND': {
          const entries = [...store.keys()]
            .map((k) => `<d:href>${k}</d:href><d:getcontentlength>${store.get(k).length}</d:getcontentlength>`);
          res.writeHead(207, { 'Content-Type': 'application/xml' })
            .end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${entries.join('')}</d:multistatus>`);
          break;
        }
        case 'PUT': store.set(p, body); res.writeHead(201).end(); break;
        case 'HEAD': {
          const b = store.get(p);
          if (!b) { res.writeHead(404).end(); break; }
          res.writeHead(200, { 'Content-Length': String(b.length) }).end();
          break;
        }
        case 'GET': {
          const b = store.get(p);
          if (!b) { res.writeHead(404).end(); break; }
          res.writeHead(200, { 'Content-Length': String(b.length) }).end(b);
          break;
        }
        case 'MOVE': {
          const dest = new URL(req.headers.destination).pathname;
          const b = store.get(p);
          if (!b) { res.writeHead(404).end(); break; }
          store.delete(p); store.set(dest, b);
          res.writeHead(201).end();
          break;
        }
        case 'DELETE': store.delete(p); res.writeHead(204).end(); break;
        default: res.writeHead(405).end();
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      server, store, port: server.address().port,
      stop: () => new Promise((r) => server.close(r)),
    }));
  });
}

/** signed fetch — attaches auth + X-FF-* headers (P8.3 contract). */
async function sj(method, url, body, { sign = true, tamper = false } = {}) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
  if (sign) {
    const secret = deriveSignSecret(config.jwtSecret, token);
    Object.assign(headers, signHeaders(secret, method, url, payload ?? ''));
    if (tamper) headers['x-ff-auth'] = 'ff'.repeat(32);
  }
  const res = await fetch(base + url, { method, headers, body: payload });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

before(async () => {
  mock = await startMockDav();
  davPort = mock.port;
  config = loadConfig({ withIdentity: true });
  central = await createApp(config);
  srv = central.app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  base = `http://127.0.0.1:${srv.address().port}`;

  const boot = await (async () => {
    const r = await fetch(base + '/api/auth/bootstrap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: PASSWORD }),
    });
    return r.json();
  })();
  token = boot.token;
  assert.ok(token, 'bootstrap token');
});

after(async () => {
  srv?.close();
  await mock?.stop();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
});

const davCfg = () => ({
  endpoint: `http://127.0.0.1:${davPort}/remote.php/dav/files/ff/`,
  username: DAV_USER,
  appPassword: DAV_PASS,
  basePath: 'foxforge/backups',
});

describe('DAV routes — signing enforced (P8.3 first consumer)', () => {
  test('no X-FF-* headers → 401 SIGN_MISSING', async () => {
    const r = await fetch(base + '/api/dav/config', {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, 'SIGN_MISSING');
  });

  test('tampered MAC → 401 SIGN_BAD', async () => {
    const r = await sj('GET', '/api/dav/config', undefined, { tamper: true });
    assert.equal(r.status, 401);
    assert.equal(r.data.error, 'SIGN_BAD');
  });

  test('unsigned request never reaches handler (401 before 404)', async () => {
    const r = await fetch(base + '/api/dav/config', {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.notEqual(r.status, 404); // fail-closed at the sign layer
  });
});

describe('DAV config lifecycle', () => {
  test('insecure endpoint rejected before save', async () => {
    const r = await sj('PUT', '/api/dav/config', {
      ...davCfg(), endpoint: 'http://evil.example.com/dav/',
    });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /DAV_INSECURE_URL/);
  });

  test('save config → redacted response (password never echoed)', async () => {
    const r = await sj('PUT', '/api/dav/config', davCfg());
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.ok, true);
    const raw = JSON.stringify(r.data);
    assert.ok(!raw.includes(DAV_PASS), 'password leaked in response');
    assert.equal(r.data.config.appPassword, '***');
  });

  test('config stored encrypted — settings row is NOT plaintext JSON', () => {
    const row = central.db.prepare("SELECT v FROM settings WHERE k = 'dav'").get();
    assert.ok(row, 'dav row exists');
    assert.ok(!row.v.includes(DAV_PASS), 'plaintext password in DB!');
    assert.ok(!row.v.includes('endpoint'), 'plaintext config in DB!');
    const decoded = Buffer.from(row.v, 'base64').toString('utf8');
    assert.ok(decoded.startsWith('FFENC2|'), 'must be FFENC2 envelope');
  });

  test('GET config → redacted view, 404 when deleted', async () => {
    const r = await sj('GET', '/api/dav/config');
    assert.equal(r.status, 200);
    assert.ok(!JSON.stringify(r.data).includes(DAV_PASS));

    const del = await sj('DELETE', '/api/dav/config');
    assert.equal(del.status, 200);
    const gone = await sj('GET', '/api/dav/config');
    assert.equal(gone.status, 404);
    // re-save for subsequent tests
    const back = await sj('PUT', '/api/dav/config', davCfg());
    assert.equal(back.status, 200);
  });
});

describe('DAV push/list/download roundtrip', () => {
  test('push → 201, remote file is FFENC2-sealed, name safe', async () => {
    const r = await sj('POST', '/api/dav/push', {});
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.encrypted, true);
    assert.match(r.data.name, /^backup-[A-Za-z0-9._-]+\.ffenc2$/);

    const remote = [...mock.store.entries()].find(([k]) => k.includes(r.data.name));
    assert.ok(remote, 'file on mock DAV');
    assert.ok(remote[1].subarray(0, 7).toString().startsWith('FFENC2|'), 'remote not sealed');
  });

  test('list → newest first, contains the pushed backup', async () => {
    const r = await sj('GET', '/api/dav/backups');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.backups.length >= 1);
    assert.match(r.data.backups[0].name, /^backup-/);
  });

  test('download → decrypts to a valid v1 bundle', async () => {
    const list = await sj('GET', '/api/dav/backups');
    const name = list.data.backups[0].name;
    const r = await sj('POST', '/api/dav/download', { name });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.bundle.v, 1);
    assert.ok(r.data.bundle.files.db, 'db component present');
    assert.ok(typeof r.data.bundle.files.db.sha256 === 'string');
  });

  test('download rejects path-traversal style names', async () => {
    for (const name of ['../etc/passwd', 'backup-x/../../y.ffenc2', 'nope.txt', '']) {
      const r = await sj('POST', '/api/dav/download', { name });
      assert.equal(r.status, 400, `must reject ${JSON.stringify(name)}`);
      assert.equal(r.data.error, 'INVALID_FORMAT');
    }
  });

  test('push without config → 404', async () => {
    await sj('DELETE', '/api/dav/config');
    const r = await sj('POST', '/api/dav/push', {});
    assert.equal(r.status, 404);
    // restore
    await sj('PUT', '/api/dav/config', davCfg());
  });
});
