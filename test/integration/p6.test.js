/**
 * P6 integration — federation node (batch sync, never overload central),
 * build queue (bounded, 429 QUEUE_FULL), extended panel stats.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import crypto from 'node:crypto';

import { verify, PURPOSES } from '../../packages/core/src/index.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p6-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'central.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500';
process.env.RATE_LIMIT_VALIDATE = '100000';
process.env.RATE_LIMIT_FED = '3';        // fresh node gets exactly3 pulls/min
process.env.BUILD_QUEUE_MAX = '2';

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');
const { fedSign } = await import('../../server/src/routes/federation.js');

let srv, base, token, central;
const PASSWORD = 'FoxForge!2026#secure';
const HWID = 'b1'.repeat(32);

async function j(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(headers.Authorization ? { Authorization: headers.Authorization } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data, headers: res.headers };
}

function pullHeaders(node, bodyObj) {
  const body = JSON.stringify(bodyObj);
  const ts = String(Date.now());
  return {
    'Content-Type': 'application/json',
    'x-ff-node': node.id,
    'x-ff-ts': ts,
    'x-ff-sig': fedSign(node.secret, 'POST', '/api/federation/pull', ts, body),
  };
}

let fedNode, validKey;
const issuedKeys = [];

before(async () => {
  const config = loadConfig({ withIdentity: true });
  central = await createApp(config);
  srv = central.app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  base = `http://127.0.0.1:${srv.address().port}`;

  const boot = await j('POST', '/api/auth/bootstrap', { username: 'admin', password: PASSWORD });
  assert.equal(boot.status, 200, JSON.stringify(boot.data));
  token = boot.data.token;

  const app = await j('POST', '/api/apps', { name: 'Demo', slug: 'demo', prefix: 'FOX' }, auth());
  assert.equal(app.status, 200, JSON.stringify(app.data));
  const keys = await j('POST', '/api/keys/generate', { slug: 'demo', expiry: 'lifetime', count: 3 }, auth());
  assert.equal(keys.status, 200, JSON.stringify(keys.data));
  for (const k of keys.data.created) issuedKeys.push(k.key);
  validKey = issuedKeys[0];

  const node = await j('POST', '/api/federation/nodes', { slug: 'demo', name: 'node-a' }, auth());
  assert.equal(node.status, 201, JSON.stringify(node.data));
  fedNode = node.data;
});

after(() => {
  srv?.close();
  for (const k of ['MODE', 'FED_CENTRAL_URL', 'FED_ID', 'FED_SECRET', 'FED_SLUG']) delete process.env[k];
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
});

function auth() { return { Authorization: `Bearer ${token}` }; }

describe('P6 federation — central side', () => {
  test('pull requires valid HMAC (missing/bad/stale → 401)', async () => {
    const noAuth = await fetch(`${base}/api/federation/pull`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'demo', cursor: 0 }),
    });
    assert.equal(noAuth.status, 401);

    const body = { slug: 'demo', cursor: 0 };
    const bad = await fetch(`${base}/api/federation/pull`, {
      method: 'POST',
      headers: { ...pullHeaders(fedNode, body), 'x-ff-sig': 'ff'.repeat(32) },
      body: JSON.stringify(body),
    });
    assert.equal(bad.status, 401);

    const staleBody = { slug: 'demo', cursor: 0 };
    const staleTs = String(Date.now() - 400_000);
    const stale = await fetch(`${base}/api/federation/pull`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-ff-node': fedNode.id,
        'x-ff-ts': staleTs,
        'x-ff-sig': fedSign(fedNode.secret, 'POST', '/api/federation/pull', staleTs, JSON.stringify(staleBody)),
      },
      body: JSON.stringify(staleBody),
    });
    assert.equal(stale.status, 401, 'stale timestamp must be rejected (replay window)');
  });

  test('batch pull paginates via cursor and ships app bundle', async () => {
    const b1 = { slug: 'demo', cursor: 0, limit: 2 };
    const r1 = await fetch(`${base}/api/federation/pull`, {
      method: 'POST', headers: pullHeaders(fedNode, b1), body: JSON.stringify(b1),
    }).then((x) => x.json());
    assert.equal(r1.items.length, 2, 'batch capped at requested limit');
    assert.equal(r1.has_more, true);
    assert.ok(r1.next_cursor > 0);
    // app bundle: salts as hex, signing keys for local validate
    assert.equal(r1.app.slug, 'demo');
    assert.match(r1.app.key_check_salt, /^[0-9a-f]{64}$/);
    assert.match(r1.app.hwid_salt, /^[0-9a-f]{64}$/);
    assert.ok(r1.app.sign_priv.includes('PRIVATE KEY'));
    assert.equal(r1.batch_limit, 100 > 2 ? 2 : 100); // clamp respected? limit=2 passes through ≤100

    const b2 = { slug: 'demo', cursor: r1.next_cursor, limit: 2 };
    const r2 = await fetch(`${base}/api/federation/pull`, {
      method: 'POST', headers: pullHeaders(fedNode, b2), body: JSON.stringify(b2),
    }).then((x) => x.json());
    assert.equal(r2.items.length, 1, 'remaining item');
    assert.equal(r2.has_more, false);
    assert.equal(r2.items[0].key, issuedKeys[2]);
    // cross-app slug rejected
    const b3 = { slug: 'other', cursor: 0 };
    const r3 = await fetch(`${base}/api/federation/pull`, {
      method: 'POST', headers: pullHeaders(fedNode, b3), body: JSON.stringify(b3),
    });
    assert.equal(r3.status, 400);
  });

  test('per-node rate budget → 429 + Retry-After (never overload central)', async () => {
    const node = await j('POST', '/api/federation/nodes', { slug: 'demo', name: 'node-rate' }, auth());
    assert.equal(node.status, 201);
    const n = node.data;
    const body = { slug: 'demo', cursor: 0, limit: 100 };
    let okCount = 0, limited = null;
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${base}/api/federation/pull`, {
        method: 'POST', headers: pullHeaders(n, body), body: JSON.stringify(body),
      });
      if (res.status === 200) okCount++;
      else if (res.status === 429) { limited = res; break; }
      else assert.fail(`unexpected status ${res.status}`);
    }
    assert.equal(okCount, 3, 'exactly RATE_LIMIT_FED=3 pulls allowed');
    assert.ok(limited, '4th pull must be throttled');
    assert.ok(Number(limited.headers.get('retry-after')) >= 1, 'Retry-After present');
    assert.equal((await limited.json()).error, 'RATE_LIMITED');
  });
});

describe('P6 federation — node side (MODE=node sync)', () => {
  test('sync pulls all batches, upserts app+licenses, validates locally', async () => {
    // fresh node → dedicated rate bucket (earlier tests consumed node-a's budget)
    const fresh = await j('POST', '/api/federation/nodes', { slug: 'demo', name: 'node-sync' }, auth());
    assert.equal(fresh.status, 201);
    process.env.MODE = 'node';
    process.env.DATA_DIR = path.join(tmp, 'nodedata');
    process.env.DB_PATH = path.join(tmp, 'node.db');
    process.env.FED_CENTRAL_URL = base;
    process.env.FED_ID = fresh.data.id;
    process.env.FED_SECRET = fresh.data.secret;
    process.env.FED_SLUG = 'demo';

    const cfg2 = loadConfig({ withIdentity: false });
    assert.equal(cfg2.mode, 'node');
    const nodeCtx = await createApp(cfg2);
    const { createFedSync } = await import('../../server/src/services/fedsync.js');
    const sync = createFedSync({ config: cfg2, db: nodeCtx.db, audit: nodeCtx.audit });
    assert.equal(sync.configured(), true);

    const r1 = await sync.syncOnce();
    assert.equal(r1.ok, true, JSON.stringify(r1));
    assert.equal(r1.throttled, undefined, '3 pulls available, not throttled');
    assert.equal(r1.synced, 3, 'all three licenses synced');

    // idempotent second run
    const r2 = await sync.syncOnce();
    assert.equal(r2.ok, true);
    assert.equal(r2.synced, 0, 'no new licenses');

    // local simpleValidate on the NODE with central-issued key
    const v = nodeCtx.license.simpleValidate({ slug: 'demo', key: validKey, hwid: HWID });
    assert.equal(v.valid, true, JSON.stringify(v));
    assert.equal(v.payload.app, 'demo');
    // response signature verifiable with CENTRAL public key (keys were copied)
    const centralApp = central.license.getApp('demo');
    const ok = verify(
      centralApp.sign_pub,
      PURPOSES.LICENSE_RES,
      v.payload,
      v.signature
    );
    assert.equal(ok, true, 'node-signed response verifies against central pubkey');

    // device limit enforced locally too
    assert.throws(() =>
      nodeCtx.license.simpleValidate({ slug: 'demo', key: validKey, hwid: 'cc'.repeat(32) })
    );

    nodeCtx.db.close?.();
    // restore central env for remaining tests
    delete process.env.MODE;
    delete process.env.FED_ID; delete process.env.FED_SECRET; delete process.env.FED_SLUG; delete process.env.FED_CENTRAL_URL;
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'central.db');
  });
});

describe('P6 build queue', () => {
  test('lua build: enqueue → run → artifact downloadable', async () => {
    const en = await j('POST', '/api/builds', {
      slug: 'demo', lang: 'lua', source: "print('server-build-ok')\n",
    }, auth());
    assert.equal(en.status, 201, JSON.stringify(en.data));
    const id = en.data.id;
    assert.equal(en.data.status, 'pending');

    let job = null;
    for (let i = 0; i < 200; i++) {
      job = (await j('GET', `/api/builds/${id}`, undefined, auth())).data;
      if (job.status === 'done' || job.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(job.status, 'done', `job failed: ${job.error}`);
    assert.equal(job.hasArtifact, true);
    assert.equal(job.error, '');
    assert.equal(job.src_path, undefined, 'filesystem paths never leak');

    const art = await fetch(`${base}/api/builds/${id}/artifact`, { headers: auth() });
    assert.equal(art.status, 200);
    const text = await art.text();
    assert.ok(text.length > 200, 'protected artifact is substantial');
    assert.ok(!text.includes('server-build-ok'), 'plaintext source must be transformed away');
  });

  test('BUG-035: directory artifact (js/go/rust dist) downloads as <id>.zip', async () => {
    // engines return `out` = a FOLDER for js/go/rust — res.download() hit
    // EISDIR → 500 while hasArtifact:true. Forge a done row whose artifact
    // is a directory; the route must zip it in memory (Go parity).
    const id = crypto.randomBytes(6).toString('hex');
    const dir = path.join(process.env.DATA_DIR, 'builds', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'loader.js'), 'console.log(1)');
    fs.writeFileSync(path.join(dir, 'bundle.jsc'), Buffer.from([0x00, 0x01, 0x02]));
    central.db.prepare(
      `INSERT INTO builds (id, slug, lang, status, error, artifact, src_path, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(id, 'demo', 'js', 'done', '', dir, '', Date.now());

    const art = await fetch(`${base}/api/builds/${id}/artifact`, { headers: auth() });
    assert.equal(art.status, 200, `directory artifact must not 500, got ${art.status}`);
    assert.match(art.headers.get('content-type') || '', /zip/);
    assert.equal(art.headers.get('content-disposition'), `attachment; filename="${id}.zip"`);
    const buf = Buffer.from(await art.arrayBuffer());
    assert.equal(buf[0], 0x50, 'PK magic low');
    assert.equal(buf[1], 0x4b, 'PK magic high');
    assert.ok(buf.includes(Buffer.from('loader.js')), 'zip lists loader.js');
    assert.ok(buf.includes(Buffer.from('bundle.jsc')), 'zip lists bundle.jsc');
  });

  test('capacity → 429 QUEUE_FULL (never unbounded)', async () => {
    // deterministic fill: pause worker (also a real ops feature: drain/maintenance)
    central.builds.setPaused(true);
    const src = 'console.log("x");\n';
    const a = await j('POST', '/api/builds', { slug: 'demo', lang: 'js', source: src }, auth());
    assert.equal(a.status, 201);
    const b = await j('POST', '/api/builds', { slug: 'demo', lang: 'js', source: src }, auth());
    assert.equal(b.status, 201, 'second slot accepted');
    const stMid = (await j('GET', '/api/stats', undefined, auth())).data.builds;
    assert.equal(stMid.pending, 2, 'both jobs wait while paused');
    assert.equal(stMid.running, 0);

    const c = await j('POST', '/api/builds', { slug: 'demo', lang: 'js', source: src }, auth());
    assert.equal(c.status, 429, `third must be rejected (st=${JSON.stringify(stMid)})`);
    assert.equal(c.data.error, 'QUEUE_FULL');
    assert.ok(Number(c.headers.get('retry-after')) >= 1);

    // resume → queue drains to completion
    central.builds.setPaused(false);
    let st = null;
    for (let i = 0; i < 400; i++) {
      st = (await j('GET', '/api/stats', undefined, auth())).data.builds;
      if (st.pending + st.running === 0) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(st.pending + st.running, 0, 'queue drains');
    assert.ok(st.done >= 3, `lua +2 js done (got ${st.done})`);
    assert.equal(st.failed, 0, `no failures (stats: ${JSON.stringify(st)})`);
    assert.equal(st.capacity, 2);
  });
});

describe('P6 panel stats', () => {
  test('GET /stats exposes queue + federation + validations', async () => {
    const r = await j('GET', '/api/stats', undefined, auth());
    assert.equal(r.status, 200);
    const s = r.data;
    // legacy keys the panel already renders
    assert.equal(typeof s.total, 'number');
    assert.equal(typeof s.active, 'number');
    assert.equal(typeof s.apps, 'number');
    // P6 extensions
    assert.equal(typeof s.validations24h, 'number');
    assert.ok(s.builds && typeof s.builds.pending === 'number');
    assert.equal(s.builds.capacity, 2);
    assert.ok(s.federation.nodes >= 1, 'node-a + node-rate registered');
    assert.ok(s.federation.lastSeen > 0, 'pulls recorded last_seen_at');
    assert.equal(s.mode, 'central');
  });

  test('panel HTML renders the CEO dashboard cards', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'panel', 'index.html'), 'utf8');
    // CRM/CEO rework: stats grid became the CEO KPI dashboard (ceo-* ids)
    assert.ok(html.includes('id="ceo-queue-row"'));
    assert.ok(html.includes('id="fed-table"'), 'federation node list');
    assert.ok(html.includes('id="ceo-v24"'));
    assert.ok(html.includes('id="view-customers"'), 'CRM section present');
    assert.ok(html.includes('id="view-audit"'), 'audit section present');
    assert.ok(html.includes('id="view-settings"'), 'settings section present');
  });
});
