/**
 * Phase 1c — CRM cents/whitelist sweep (ROADMAP §1c).
 * Attack/boundary lens (REBUILD-PLAN §7): repro first (RED), fix → GREEN.
 *
 * BUG-013  cleanAmount coerced non-number types: `true` → 1 cent,
 *          `"5000"` → 5000 — type confusion on the money field.
 * BUG-014  PATCH customer {status: ""} silently RESET the status to
 *          'lead' (shared cleanStatus default) instead of a no-op —
 *          a churned/active customer could flip to lead on a typo'd
 *          payload. (updateDeal already defaults to deal.status — only
 *          the customer path hardcodes 'lead'.)
 * BUG-015  PATCH keys/:id/customer with the customerId field MISSING
 *          performed a silent UNLINK (undefined treated like null) —
 *          destructive default on an absent field.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PASSWORD = 'FoxForge!2026#p1c';

describe('Phase 1c · CRM sweep', () => {
  let server, base, tmp, token;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p1c-'));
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
      body: JSON.stringify({ username: 'p1cadmin', password: PASSWORD }),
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
  const newCustomer = async (extra = {}) => {
    const r = await auth('POST', '/api/customers', { name: 'P1C Cust', ...extra });
    assert.equal(r.status, 200);
    return (await r.json()).customer;
  };

  // ── BUG-013 ─────────────────────────────────────────────────────
  test('BUG-013: amountCents accepts numbers only — no type coercion', async () => {
    const c = await newCustomer();
    // boolean must not become 1 cent
    const bool = await auth('POST', `/api/customers/${c.id}/deals`, { title: 'Bool', amountCents: true });
    assert.equal(bool.status, 400, `boolean amount must be rejected, got ${bool.status}`);
    // string must not silently parse
    const str = await auth('POST', `/api/customers/${c.id}/deals`, { title: 'Str', amountCents: '5000' });
    assert.equal(str.status, 400, `string amount must be rejected, got ${str.status}`);
    // legitimate integer still works
    const ok = await auth('POST', `/api/customers/${c.id}/deals`, { title: 'Good', amountCents: 5000 });
    assert.equal(ok.status, 200, 'integer cents accepted');
    assert.equal((await ok.json()).deal.amount_cents, 5000);
  });

  // ── BUG-014 ─────────────────────────────────────────────────────
  test('BUG-014: PATCH {status:""} does not silently reset to lead', async () => {
    const c = await newCustomer({ status: 'churned' });
    const r = await auth('PATCH', `/api/customers/${c.id}`, { status: '' });
    assert.equal(r.status, 200);
    const after = (await r.json()).customer;
    assert.equal(after.status, 'churned', `empty status must not flip churned → lead, got ${after.status}`);
    // explicit valid value still applies
    const r2 = await auth('PATCH', `/api/customers/${c.id}`, { status: 'active' });
    assert.equal((await r2.json()).customer.status, 'active');
    // invalid value still rejected
    const r3 = await auth('PATCH', `/api/customers/${c.id}`, { status: 'bogus' });
    assert.equal(r3.status, 400, 'invalid enum still 400');
  });

  // ── BUG-015 ─────────────────────────────────────────────────────
  test('BUG-015: PATCH keys/:id/customer without the field does not unlink', async () => {
    const c = await newCustomer();
    const app = await auth('POST', '/api/apps', { name: 'P1C App', slug: 'p1c-app' });
    assert.equal(app.status, 200);
    const gen = await auth('POST', '/api/keys/generate', { slug: 'p1c-app', expiry: 'monthly', count: 1 });
    const keyId = (await gen.json()).created[0].id;

    // link, then attempt a no-op patch with the field missing
    const link = await auth('PATCH', `/api/keys/${keyId}/customer`, { customerId: c.id });
    assert.equal(link.status, 200);
    const bare = await auth('PATCH', `/api/keys/${keyId}/customer`, {});
    assert.equal(bare.status, 400, `missing customerId must not act, got ${bare.status}`);
    // linkage intact
    const keys = await (await auth('GET', '/api/keys?limit=500')).json();
    const row = keys.keys.find((k) => k.id === keyId);
    assert.equal(row.customer_id, c.id, 'link survived the bare patch');

    // explicit null still unlinks; explicit id still links
    const un = await auth('PATCH', `/api/keys/${keyId}/customer`, { customerId: null });
    assert.equal(un.status, 200);
    assert.equal((await un.json()).customerId, null);
    const relink = await auth('PATCH', `/api/keys/${keyId}/customer`, { customerId: c.id });
    assert.equal(relink.status, 200);
  });
});
