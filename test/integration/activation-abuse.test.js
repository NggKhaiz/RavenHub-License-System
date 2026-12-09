/**
 * Plan §B5 — activation abuse gates:
 *   · validate budget: 6th request inside the window → 429 + Retry-After
 *   · malformed hwid → 400 INVALID_FORMAT (never500)
 *   · suspended / revoked key → 400 LICENSE_* (status transitions enforced)
 * Isolated env: RATE_LIMIT_VALIDATE=5 makes the6th request deterministic.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-abuse-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'abuse.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500';
process.env.RATE_LIMIT_VALIDATE = '5'; // the whole point of this file

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');

let srv, base, token, key, keyId, slug = 'abuse-app';

async function post(url, body, headers = {}) {
  const res = await fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  const config = loadConfig({ withIdentity: true });
  const central = await createApp(config);
  srv = central.app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  base = `http://127.0.0.1:${srv.address().port}`;

  const boot = await post('/api/auth/bootstrap', { username: 'admin', password: 'Abuse-Pass-9021!' });
  token = boot.data.token;
  assert.ok(token, 'bootstrap token');

  await post('/api/apps', { name: 'Abuse App', prefix: 'ABU' }, { Authorization: `Bearer ${token}` })
    .then((r) => { slug = r.data.slug; });
  const gen = await post('/api/keys/generate', { slug, expiry: 'lifetime', count: 1 },
    { Authorization: `Bearer ${token}` });
  key = gen.data.created[0].key;
  keyId = gen.data.created[0].id;
  assert.ok(key && keyId);
});

after(async () => {
  srv?.close();
  for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_VALIDATE']) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('activation abuse (§B5)', () => {
  const hwid = 'd'.repeat(64);

  test('6th validate inside the window → 429 + Retry-After (budget=5)', async () => {
    const seen = [];
    for (let i = 0; i < 7; i++) {
      const r = await post('/api/v1/validate', { slug, key, hwid });
      seen.push(r.status);
    }
    // first5 fit the budget; from the6th every request must429
    assert.deepEqual(seen.slice(0, 5), [200, 200, 200, 200, 200], `first5: ${seen}`);
    assert.ok(seen.slice(5).every((s) => s === 429), `requests6+ must429, got ${seen}`);
    const last = await post('/api/v1/validate', { slug, key, hwid });
    assert.equal(last.status, 429);
    assert.ok(last.headers.get('retry-after'), '429 carries Retry-After');
    assert.equal(last.data.error, 'RATE_LIMITED');
  });


});
