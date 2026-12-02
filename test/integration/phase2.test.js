/**
 * Phase 2 — SECURITY HARDENING pass 2 ("apply all").
 *
 * 2a. FFC2 cache keystream/IV: deterministic XOR keystream = two-time pad —
 *     two different payloads under one cache key XOR-leak plaintext XOR.
 * 2b. Audit chain verify: keyed hashes must be compared constant-time.
 * 2c. Federation node revocation: a leaked/lost node secret must be
 *     revocable via DELETE /nodes/:id (old secret → 401 immediately).
 * 2d. Audit-vs-action atomicity: a mutation that cannot record its audit
 *     row must ROLL BACK (no invisible actions, no unaudited state).
 * 2e. Attack-suite regressions: artifact path traversal (encoded `..%2f`).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runLua } from '../../packages/engines/lua/src/runner.js';
import { fedSign } from '../../server/src/routes/federation.js';

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');

// ── 2a. sdk-lua FFC2 two-time pad ────────────────────────────────
describe('Phase 2a — FFC2 cache keystream (IV reuse)', () => {
  const ffSrc = fs.readFileSync(path.join(ROOT, 'packages/sdk-lua/src/ff.lua'), 'utf8');
  let saltHex, hwidSaltHex, goodKey;

  before(async () => {
    const { generateKey } = await import('../../packages/core/src/keyfmt.js');
    saltHex = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('hex');
    hwidSaltHex = Buffer.from(Array.from({ length: 32 }, (_, i) => 200 - i)).toString('hex');
    goodKey = generateKey({ prefix: 'FOX', salt: Buffer.from(saltHex, 'hex') }).key;
  });

  function luaWithFf(body, { memoryIo = false } = {}) {
    const ioSetup = memoryIo
      ? 'local __store = {}\nlocal __io = { read = function(p) return __store[p] end, write = function(p,d) __store[p]=d return true end }'
      : 'local __io = nil';
    const ffMod = ffSrc.replace(/return FF\s*$/, 'return FF\nend)()');
    return runLua(`local FF = (function()\n${ffMod}\n${ioSetup}\n${body}`);
  }

  test('different payloads under one cache key must not share a keystream (no two-time pad)', () => {
    const HWID = 'ab'.repeat(32);
    const r = luaWithFf(`
      local K = ${JSON.stringify(goodKey)}
      local hwid = "${HWID}"
      local cfg = {
        slug = "demo", checkSalt = "${saltHex}", hwidSalt = "${hwidSaltHex}",
        hwid = hwid,
        io = __io, cachePath = "iv1",
        transport = function(ctx)
          local nonce = (ctx.now == 1000000) and "n1" or "n2"
          return { key = ctx.key, exp = 0, iat = ctx.now, nonce = nonce }
        end,
      }
      local ok1 = FF.validate(cfg, { key = K, now = 1000000 })
      local raw1 = __io.read("iv1")
      local enc1 = raw1 and raw1:match("^FFC2|([0-9A-Fa-f]+)|")
      __io.write("iv1", "")
      local ok2 = FF.validate(cfg, { key = K, now = 2000000 })
      local raw2 = __io.read("iv1")
      local enc2 = raw2 and raw2:match("^FFC2|([0-9A-Fa-f]+)|")
      if not (ok1 and ok2 and enc1 and enc2) then print("SAVE_FAILED") return end

      local function bxor8(a, b)
        local r, p = 0, 1
        for _ = 1, 8 do
          local x, y = a % 2, b % 2
          if x ~= y then r = r + p end
          a, b, p = (a - x) / 2, (b - y) / 2, p * 2
        end
        return r
      end
      local function hex2bytes(h)
        if #h % 2 ~= 0 then return nil end
        local out = {}
        for i = 1, #h, 2 do
          local n = tonumber(h:sub(i, i + 1), 16)
          if not n then return nil end
          out[#out + 1] = n
        end
        return out
      end
      local function xorarr(a, b)
        if not a or not b or #a ~= #b then return nil end
        local out = {}
        for i = 1, #a do out[i] = bxor8(a[i], b[i]) end
        return out
      end
      local function arr2hex(bs)
        local out = {}
        for i = 1, #bs do out[i] = string.format("%02x", bs[i]) end
        return table.concat(out)
      end
      local function str2arr(s) return { s:byte(1, -1) } end
      -- known plaintexts — save_cache order: v,key,exp,iat,hwid,createdAt,nonce
      local pl1 = "v=1&key=" .. K .. "&exp=0&iat=1000000&hwid=" .. hwid .. "&createdAt=1000000&nonce=n1"
      local pl2 = "v=1&key=" .. K .. "&exp=0&iat=2000000&hwid=" .. hwid .. "&createdAt=2000000&nonce=n2"
      -- classic two-time-pad attack: ct1 XOR ct2 == pt1 XOR pt2 iff keystream reused
      local cxx = xorarr(hex2bytes(enc1), hex2bytes(enc2))
      local pxx = xorarr(str2arr(pl1), str2arr(pl2))
      if not cxx or not pxx then print("XOR_INPUT_BAD") return end
      print(arr2hex(cxx) == arr2hex(pxx))
    `, { memoryIo: true });
    assert.equal(r.error, null, r.error);
    assert.ok(!r.output.includes('SAVE_FAILED'), 'cache must save twice in a row');
    // Pre-fix (deterministic keystream): prints true → LEAK. Post-fix: false.
    assert.equal(r.output.trim(), 'false',
      'FFC2 must derive a fresh keystream per write — ct XOR must not equal pt XOR');
  });
});

// ── 2b–2e. server hardening ───────────────────────────────────────
describe('Phase 2b–2e — server hardening', () => {
  let tmp, ctx, server, base, token;

  const j = (method, p, body) => fetch(base + p, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      Origin: base,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p2-'));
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
      body: JSON.stringify({ username: 'p2admin', password: 'P2-Pass-77321!' }),
    })).json();
    token = boot.token;
  });

  after(() => {
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_AUTH', 'RATE_LIMIT_IP']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('audit verify compares chain hashes in constant time (source contract)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'server/src/services/audit.js'), 'utf8');
    assert.ok(!/r\.prev_hash\s*!==\s*prev/.test(src),
      'prev_hash must not be compared with !== (timing leak on keyed hash)');
    assert.ok(!/r\.hash\s*!==\s*expect/.test(src),
      'expected hash must not be compared with !== (timing leak on keyed hash)');
    const verifyBody = src.slice(src.indexOf('function verify'));
    assert.match(verifyBody, /timingSafeEqual|timingEqual/,
      'verify() must use a constant-time comparison helper');
  });

  test('federation node revocation — DELETE /nodes/:id kills the old secret', async () => {
    await j('POST', '/api/apps', { name: 'FedApp', slug: 'fed-app' });
    const node = await (await j('POST', '/api/federation/nodes',
      { slug: 'fed-app', name: 'node-1' })).json();
    assert.ok(node.id && node.secret, 'node created with one-time secret');

    const body = { slug: 'fed-app', cursor: 0, limit: 50 };
    const ts = String(Date.now());
    const bodyStr = JSON.stringify(body);
    const pull = () => fetch(`${base}/api/federation/pull`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-ff-node': node.id,
        'x-ff-ts': ts,
        'x-ff-sig': fedSign(node.secret, 'POST', '/api/federation/pull', ts, bodyStr),
      },
      body: bodyStr,
    });
    assert.equal((await pull()).status, 200, 'sanity: pull works before revoke');

    const del = await j('DELETE', `/api/federation/nodes/${node.id}`);
    assert.equal(del.status, 200, `revoke must succeed, got ${del.status}: ${await del.clone().text()}`);

    assert.equal((await pull()).status, 401, 'revoked secret must stop working immediately');

    const list = await (await j('GET', '/api/federation/nodes')).json();
    assert.ok(!list.nodes.some((n) => n.id === node.id), 'revoked node gone from list');

    const aud = await (await j('GET', '/api/audit')).json();
    const rows = aud.rows || aud.entries || aud.audit || [];
    assert.ok(rows.some((r) => r.action === 'fed.revoke'), 'fed.revoke recorded in audit chain');
    const ver = await (await j('GET', '/api/audit/verify')).json();
    assert.equal(ver.ok, true, 'chain intact after revoke (atomic pair)');
  });

  test('mutation rolls back when its audit row cannot be written (atomic pair)', async () => {
    const ok = await j('POST', '/api/apps', { name: 'Atomic', slug: 'atomic-app' });
    assert.equal(ok.status, 200, 'sanity: normal create works');

    // sabotage: make audit unwritable (drain first so the flusher idles)
    ctx.audit.drain();
    ctx.db.exec('ALTER TABLE audit RENAME TO audit_hidden');
    try {
      const r = await j('POST', '/api/apps', { name: 'Ghost', slug: 'ghost-app' });
      assert.equal(r.status, 500, 'audit failure must fail the request (fail-closed)');
      const list = await (await j('GET', '/api/apps')).json();
      assert.ok(!list.apps.some((a) => a.slug === 'ghost-app'),
        'mutation must NOT persist when its audit row fails — invisible actions are the bug');
    } finally {
      ctx.db.exec('ALTER TABLE audit_hidden RENAME TO audit');
    }
    // and the chain still verifies after recovery
    const ver = await (await j('GET', '/api/audit/verify')).json();
    assert.equal(ver.ok, true, 'chain intact after sabotage recovery');
  });

  test('build artifact route rejects encoded path traversal', async () => {
    const ids = [
      '..%2f..%2f..%2fetc%2fpasswd',
      '%2e%2e%2f%2e%2e%2fsecrets.json',
      '....%2f....%2fetc%2fpasswd',
    ];
    for (const id of ids) {
      const r = await fetch(`${base}/api/builds/${id}/artifact`,
        { headers: { Authorization: `Bearer ${token}`, Origin: base } });
      assert.equal(r.status, 404, `traversal id ${id} must 404, got ${r.status}`);
      const txt = await r.text();
      assert.ok(!txt.includes('root:'), 'no /etc/passwd leak');
    }
    const st = await fetch(`${base}/api/builds/..%2f..%2fetc%2fpasswd`,
      { headers: { Authorization: `Bearer ${token}`, Origin: base } });
    assert.equal(st.status, 404, 'status endpoint equally immune');
  });
});
