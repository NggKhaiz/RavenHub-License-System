/**
 * CRM (customers + deals) + CEO dashboard API — TDD red-green.
 * Covers: JWT gate, origin gate, whitelist validation, cascade rules
 * (license rows survive customer deletion), key↔customer linking, and
 * deterministic CEO aggregates (integer cents — no float money).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PASSWORD = 'FoxForge!2026#crm';

describe('CRM + CEO API', () => {
  let server, base, tmp, token;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-crm-'));
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'x.db');
    process.env.RATE_LIMIT_IP = '500';
    process.env.RATE_LIMIT_AUTH = '100';
    process.env.RATE_LIMIT_GLOBAL = '2000';
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    const ctx = await createApp(loadConfig({ withIdentity: true }));
    await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
    base = `http://127.0.0.1:${server.address().port}`;
    const boot = await (await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'crmadmin', password: PASSWORD }),
    })).json();
    token = boot.token;
  });

  after(() => {
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_IP', 'RATE_LIMIT_AUTH', 'RATE_LIMIT_GLOBAL']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const auth = (method, u, body) => fetch(base + u, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { Origin: base } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  test('requires JWT', async () => {
    const res = await fetch(`${base}/api/customers`);
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, 'UNAUTHORIZED');
  });

  test('rejects cross-origin create (CSRF)', async () => {
    const res = await fetch(`${base}/api/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: 'Evil Co' }),
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'ORIGIN_REJECTED');
  });

  test('create customer — valid payload returns record', async () => {
    const res = await auth('POST', '/api/customers', { name: 'Acme Studios', email: 'ceo@acme.dev', company: 'Acme', status: 'lead' });
    assert.equal(res.status, 200);
    const d = await res.json();
    assert.equal(d.customer.name, 'Acme Studios');
    assert.equal(d.customer.status, 'lead');
    assert.ok(d.customer.id >= 1);
    assert.ok(d.customer.created_at >= 1);
  });

  test('validation whitelist: bad status / bad email / empty name → 400', async () => {
    for (const body of [
      { name: 'X', status: 'nonsense' },
      { name: 'X', email: 'not-an-email' },
      { name: '   ' },
      { name: 'N', email: `${'a'.repeat(250)}@x.co` },
      { name: 'N', notes: 'n'.repeat(5000) },
    ]) {
      const res = await auth('POST', '/api/customers', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal((await res.json()).error, 'INVALID_ARGUMENT');
    }
  });

  test('list + search filter', async () => {
    await auth('POST', '/api/customers', { name: 'Globex Corp', email: 'a@globex.io' });
    const res = await auth('GET', '/api/customers');
    assert.equal(res.status, 200);
    const d = await res.json();
    assert.ok(d.customers.length >= 2);
    const q = await auth('GET', '/api/customers?q=globex');
    const qd = await q.json();
    assert.equal(qd.customers.length, 1);
    assert.equal(qd.customers[0].name, 'Globex Corp');
  });

  test('patch whitelist: unknown fields dropped, bad values rejected', async () => {
    const created = await (await auth('POST', '/api/customers', { name: 'Patch Me' })).json();
    const id = created.customer.id;
    // unknown field must not be persisted (whitelist)
    const res = await auth('PATCH', `/api/customers/${id}`, { status: 'active', notes: 'moved to active', evil: 'x' });
    assert.equal(res.status, 200);
    const detail = await (await auth('GET', `/api/customers/${id}`)).json();
    assert.equal(detail.customer.status, 'active');
    assert.equal(detail.customer.notes, 'moved to active');
    assert.equal(detail.customer.evil, undefined);
    // bad enum rejected
    const bad = await auth('PATCH', `/api/customers/${id}`, { status: 'zombie' });
    assert.equal(bad.status, 400);
    // 404 unknown id
    const missing = await auth('GET', '/api/customers/999999');
    assert.equal(missing.status, 404);
  });

  test('deals: create, amount integer cents, CEO aggregates', async () => {
    const c = await (await auth('POST', '/api/customers', { name: 'DealCo', status: 'active' })).json();
    const id = c.customer.id;
    // invalid amounts rejected
    assert.equal((await auth('POST', `/api/customers/${id}/deals`, { title: 'Bad', amountCents: -5 })).status, 400);
    assert.equal((await auth('POST', `/api/customers/${id}/deals`, { title: 'Bad', amountCents: 12.5 })).status, 400);
    assert.equal((await auth('POST', `/api/customers/${id}/deals`, { title: '', amountCents: 100 })).status, 400);
    // valid open deal + won deal
    assert.equal((await auth('POST', `/api/customers/${id}/deals`, { title: 'Seat pack', amountCents: 5000 })).status, 200);
    const won = await auth('POST', `/api/customers/${id}/deals`, { title: 'Annual', amountCents: 120000 });
    assert.equal(won.status, 200);
    const dealId = (await won.json()).deal.id;
    assert.equal((await auth('PATCH', `/api/deals/${dealId}`, { status: 'won' })).status, 200);

    const ceo = await (await auth('GET', '/api/ceo')).json();
    assert.ok(ceo.customers.total >= 3);
    assert.ok(ceo.customers.lead >= 1);
    assert.ok(ceo.deals.won.count >= 1);
    assert.ok(ceo.deals.won.amountCents >= 120000);
    assert.ok(ceo.deals.open.amountCents >= 5000);
    assert.ok(Number.isInteger(ceo.deals.won.amountCents), 'money stays integer cents');
    assert.ok(ceo.validations24h >= 0);
    assert.ok(ceo.licenses.total >= 0);
  });

  test('key ↔ customer linking + delete unlinks without deleting license', async () => {
    // app + key
    await auth('POST', '/api/apps', { name: 'CRM App', slug: 'crmapp', prefix: 'CRM' });
    const c = await (await auth('POST', '/api/customers', { name: 'KeyHolder' })).json();
    const cid = c.customer.id;
    const keys = await (await auth('POST', '/api/keys/generate', { slug: 'crmapp', expiry: 'lifetime', count: 1, customerId: cid })).json();
    const keyId = keys.created[0].id;

    // customer detail shows the license
    const detail = await (await auth('GET', `/api/customers/${cid}`)).json();
    assert.equal(detail.licenses.length, 1);
    assert.equal(detail.licenses[0].id, keyId);

    // unlink via PATCH key
    const un = await auth('PATCH', `/api/keys/${keyId}/customer`, { customerId: null });
    assert.equal(un.status, 200);
    const afterUnlink = await (await auth('GET', `/api/customers/${cid}`)).json();
    assert.equal(afterUnlink.licenses.length, 0);

    // relink, then delete customer → license row survives, customer_id cleared
    await auth('PATCH', `/api/keys/${keyId}/customer`, { customerId: cid });
    const del = await auth('DELETE', `/api/customers/${cid}`);
    assert.equal(del.status, 200);
    const keysAfter = await (await auth('GET', '/api/keys?limit=100')).json();
    const survived = keysAfter.keys.find((k) => k.id === keyId);
    assert.ok(survived, 'license must survive customer deletion');
    const orphan = await auth('GET', `/api/customers/${cid}`);
    assert.equal(orphan.status, 404);
    // link endpoint rejects unknown ids
    assert.equal((await auth('PATCH', `/api/keys/${keyId}/customer`, { customerId: 999999 })).status, 404);
  });

  test('CEO endpoint exposes platform health alongside business KPIs', async () => {
    const ceo = await (await auth('GET', '/api/ceo')).json();
    assert.ok(ceo.health, 'health block required');
    assert.ok('auditOk' in ceo.health);
    assert.ok('builds' in ceo.health);
    assert.ok('mode' in ceo);
  });
});
