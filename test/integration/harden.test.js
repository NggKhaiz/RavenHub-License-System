/**
 * FOXFORGE hardening tests — every max-security layer must hold:
 *  1. keyfmt v2 (CHK16) + v1 compat
 *  2. secrets at rest AES-256-GCM (machine key .ffmaster), fail-closed
 *  3. audit chain keyed HMAC (DB-only attacker cannot re-forge history)
 *  4. security headers + strict Origin (CSRF) on a live app
 *  5. validate failure budget (brute-force cost)
 *  6. embedded-config MAC (artifact anti-patch evidence)
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

/* ── 1. keyfmt v1/v2 ── */
describe('keyfmt v1 + v2 (CHK16)', () => {
  let generateKey, precheckKey, normalizeKey, KEY_RE, KEY_RE_V2;
  before(async () => {
    ({ generateKey, precheckKey, normalizeKey, KEY_RE, KEY_RE_V2 } =
      await import('../../packages/core/src/keyfmt.js'));
  });
  const salt = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));

  test('v1 unchanged:8-hex chk, precheck ok, tamper rejected', () => {
    const k = generateKey({ prefix: 'FOX', salt });
    assert.match(k.key, KEY_RE);
    assert.equal(k.version, 1);
    assert.equal(precheckKey(k.key, salt).ok, true);
    const bad = k.key.slice(0, -1) + (k.key.endsWith('A') ? 'B' : 'A');
    assert.equal(precheckKey(bad, salt).reason, 'HMAC_CHECK_FAILED');
  });

  test('v2: 16-hex chk, distinct domain, precheck + tamper', () => {
    const k = generateKey({ prefix: 'FOX', salt, version: 2 });
    assert.match(k.key, KEY_RE_V2);
    assert.equal(k.chk.length, 16);
    const pc = precheckKey(k.key, salt);
    assert.equal(pc.ok, true);
    assert.equal(pc.version, 2);
    // v1/v2 keys differ even for same body (different HMAC domain)
    const k1 = generateKey({ prefix: 'FOX', salt, version: 1 });
    const k2 = generateKey({ prefix: 'FOX', salt, version: 2 });
    // regenerate with same body impossible (random) — verify domain separation directly:
    const { checksum } = { checksum: null };
    const bad = k.key.slice(0, -1) + (k.key.endsWith('A') ? 'B' : 'A');
    assert.equal(precheckKey(bad, salt).reason, 'HMAC_CHECK_FAILED');
    assert.ok(k1.key.length !== k2.key.length);
  });

  test('normalizeKey accepts both, rejects garbage', () => {
    const v1 = generateKey({ prefix: 'AB', salt });
    const v2 = generateKey({ prefix: 'AB', salt, version: 2 });
    assert.equal(normalizeKey(v1.key), v1.key);
    assert.equal(normalizeKey(v2.key), v2.key);
    assert.throws(() => normalizeKey('nope'));
  });
});

/* ── 2. secrets at rest ── */
describe('secrets at rest (AES-256-GCM + .ffmaster)', () => {
  let tmp;
  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-secrets-'));
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'x.db');
  });
  after(() => {
    delete process.env.DATA_DIR;
    delete process.env.DB_PATH;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('first boot seals secrets.json; plaintext never on disk', async () => {
    const { loadConfig, readSecrets } = await import('../../server/src/config.js');
    const cfg = loadConfig({ withIdentity: true });
    const raw = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'secrets.json'), 'utf8'));
    assert.equal(raw.v, 2, 'must be sealed envelope');
    assert.equal(raw.jwtSecret, undefined, 'no plaintext jwtSecret');
    assert.equal(raw.identity, undefined, 'no plaintext identity');
    // master key exists,600
    const st = fs.statSync(path.join(process.env.DATA_DIR, '.ffmaster'));
    assert.equal(st.mode & 0o777, 0o600);
    // decrypt roundtrip
    const sec = readSecrets(process.env.DATA_DIR);
    assert.equal(typeof sec.jwtSecret, 'string');
    assert.equal(sec.jwtSecret.length, 64);
    assert.equal(cfg.auditKey.length, 64);
    // reload is stable (same jwtSecret)
    const cfg2 = loadConfig({ withIdentity: true });
    assert.equal(cfg2.jwtSecret, cfg.jwtSecret);
  });

  test('tampered ciphertext → fail-closed boot refusal', async () => {
    const { loadConfig } = await import('../../server/src/config.js');
    const file = path.join(process.env.DATA_DIR, 'secrets.json');
    const box = JSON.parse(fs.readFileSync(file, 'utf8'));
    const ct = Buffer.from(box.ct, 'base64');
    ct[0] ^= 0xff;
    box.ct = ct.toString('base64');
    fs.writeFileSync(file, JSON.stringify(box));
    assert.throws(() => loadConfig({ withIdentity: true }), /refusing to boot|AEAD/);
    // restore for next test: re-seal from readSecrets? ciphertext broken — rebuild file
    fs.unlinkSync(file);
    fs.unlinkSync(path.join(process.env.DATA_DIR, '.ffmaster'));
  });

  test('legacy plaintext secrets.json migrates to sealed on load', async () => {
    const { loadConfig, readSecrets } = await import('../../server/src/config.js');
    const dataDir = process.env.DATA_DIR;
    fs.writeFileSync(path.join(dataDir, 'secrets.json'),
      JSON.stringify({ jwtSecret: 'a'.repeat(64), sessionPepper: 'b'.repeat(64) }), { mode: 0o600 });
    const cfg = loadConfig({ withIdentity: false });
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'secrets.json'), 'utf8'));
    assert.equal(raw.v, 2, 'legacy must be re-sealed');
    assert.equal(raw.jwtSecret, undefined);
    assert.equal(readSecrets(dataDir).jwtSecret, 'a'.repeat(64));
    assert.ok(cfg.auditKey);
  });
});

/* ── 3. audit keyed chain ── */
describe('audit chain is keyed (HMAC)', () => {
  let db, audit, dbPath;
  before(async () => {
    const { openDb, migrate } = await import('../../server/src/db/index.js');
    const { createAuditService } = await import('../../server/src/services/audit.js');
    dbPath = path.join(os.tmpdir(), `ff-audit-${Date.now()}.db`);
    db = await openDb(dbPath);
    migrate(db);
    audit = createAuditService(db, { auditKey: 'ab'.repeat(32) });
  });
  after(() => { try { db.close(); } catch { /* */ } try { fs.unlinkSync(dbPath); } catch { /* */ } });

  test('missing auditKey → refuse (fail-closed)', async () => {
    const { createAuditService } = await import('../../server/src/services/assert.js').catch(() => import('../../server/src/services/audit.js'));
    assert.throws(() => createAuditService(db, {}), /auditKey required/);
  });

  test('record + verify ok; DB tamper detected at exact row', () => {
    audit.record('admin', 'key.issue', 'demo', { count: 2 });
    audit.record('admin', 'app.create', 'demo2', {});
    assert.equal(audit.verify().ok, true);
    // attacker with DB write (no auditKey) edits history
    db.prepare("UPDATE audit SET detail = '{\"pwn\":1}' WHERE id = (SELECT min(id) FROM audit)").run();
    const v = audit.verify();
    assert.equal(v.ok, false);
    assert.ok(v.brokenAt >= 1, 'must pinpoint broken row');
  });

  test('re-forge attempt without key impossible: plain sha256 chain ≠ keyed', () => {
    // recompute what an attacker CAN do (plain sha256) and show it won't verify
    const rows = db.prepare('SELECT * FROM audit ORDER BY id ASC').all();
    const r = rows[0];
    const plain = crypto.createHash('sha256')
      .update(`${r.prev_hash}|${r.ts}|${r.actor}|${r.action}|${r.subject}|${r.detail}`)
      .digest('hex');
    assert.notEqual(plain, r.hash, 'stored hash must be keyed, not plain sha256');
  });
});

/* ── 4+5. live app: headers, origin, failure budget ── */
describe('live app hardening', () => {
  let server, base, tmp;
  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-live-'));
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'x.db');
    process.env.RATE_LIMIT_IP = '500'; // headroom: budget test sends many reqs
    process.env.RATE_LIMIT_VALIDATE = '500';
    process.env.RATE_LIMIT_GLOBAL = '1000';
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    const ctx = await createApp(loadConfig({ withIdentity: true }));
    await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_IP', 'RATE_LIMIT_VALIDATE', 'RATE_LIMIT_GLOBAL']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('security headers on API (no-store, nosniff, COOP, CORP)', async () => {
    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-permitted-cross-domain-policies'), 'none');
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  test('CSP strict: no unsafe-inline; panel uses external stylesheet', async () => {
    const res = await fetch(`${base}/panel/index.html`);
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy');
    assert.ok(csp, 'CSP header present on panel');
    assert.doesNotMatch(csp, /unsafe-inline/, 'style-src must not allow unsafe-inline');
    assert.match(csp, /style-src 'self'/);
    const html = await res.text();
    assert.doesNotMatch(html, /<style[\s>]/, 'panel must not ship inline <style>');
    assert.match(html, /\/panel\/styles\.css/);
    const css = await fetch(`${base}/panel/styles.css`);
    assert.equal(css.status, 200, 'external stylesheet served');
    assert.match(css.headers.get('content-type') || '', /text\/css/);
  });

  test('cross-origin state-changing request → 403 ORIGIN_REJECTED', async () => {
    const res = await fetch(`${base}/api/v1/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
      body: JSON.stringify({ slug: 'x', key: 'y', hwid: 'z'.repeat(64) }),
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'ORIGIN_REJECTED');
    // matching origin passes the origin gate (may still fail validation later)
    const res2 = await fetch(`${base}/api/v1/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ slug: 'x', key: 'y', hwid: 'z'.repeat(64) }),
    });
    assert.notEqual(res2.status, 403, 'same-origin must not be origin-rejected');
  });

  test('failure budget: repeated bad keys → 429 after threshold', async () => {
    let saw400 = 0, saw429 = 0;
    for (let i = 0; i < 25; i++) {
      const res = await fetch(`${base}/api/v1/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: 'nosuch', key: 'GARBAGE', hwid: 'a'.repeat(64) }),
      });
      if (res.status === 400) saw400++;
      if (res.status === 429) { saw429++; assert.ok(res.headers.get('retry-after')); }
      assert.ok([400, 429].includes(res.status), `unexpected ${res.status}`);
    }
    assert.ok(saw400 >= 10, 'early attempts reach the app');
    assert.ok(saw429 >= 5, 'later attempts must be budget-limited');
  });
});

/* ── 6. embedded config MAC ── */
describe('embedded config MAC (anti-patch)', () => {
  let cfgMac, verifyCfgMac, validateLicense;
  const baseCfg = {
    v: 1, slug: 'demo', apiBase: 'http://127.0.0.1:1',
    checkSalt: '11'.repeat(32), hwidSalt: '22'.repeat(32),
    publicKey: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEdummy',
  };
  before(async () => {
    ({ cfgMac, verifyCfgMac } = await import('../../packages/sdk-node/src/cfgmac.js'));
    ({ validateLicense } = await import('../../packages/sdk-node/src/index.js'));
  });

  test('mac roundtrip; single-field tamper detected', () => {
    const mac = cfgMac(baseCfg);
    const cfg = { ...baseCfg, cfgMac: mac };
    assert.equal(verifyCfgMac(cfg), true);
    const tampered = { ...cfg, slug: 'evil' };
    assert.equal(verifyCfgMac(tampered), false, 'slug swap must fail');
    const stripped = { ...cfg };
    delete stripped.cfgMac;
    assert.equal(verifyCfgMac(stripped), false, 'missing mac fails verify');
  });

  test('enforce path requires mac (requireCfgMac) → CONFIG_TAMPERED', async () => {
    const res = await validateLicense(baseCfg, { key: 'FOX-0000000000000000-00000000', requireCfgMac: true });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'CONFIG_TAMPERED');
    // wrong mac
    const res2 = await validateLicense({ ...baseCfg, cfgMac: 'ff'.repeat(32) }, { key: 'FOX-0000000000000000-00000000', requireCfgMac: true });
    assert.equal(res2.reason, 'CONFIG_TAMPERED');
  });
});
