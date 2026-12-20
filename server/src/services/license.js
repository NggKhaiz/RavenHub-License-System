/**
 * FoxForge license service — multi-app licensing over the FF1 protocol.
 *
 * Per-app isolation: every app owns its ECDSA keypair + key-check salt +
 * HWID salt → compromise of one app cannot forge licenses for another.
 *
 * Handshake (see core tests for the reference flow):
 *   INIT   client → {v, slug, clientPub}
 *          server → {nonce, serverPub, authSig}   (authSig = server identity over transcript)
 *   VERIFY client → {nonce, box}  (AEAD under kC2S, aad=FF1|nonce|c2s)
 *          server: derive → open → precheck HMAC → license checks →
 *                  sign envelope (app key, LICENSE_RES) → seal under kS2C
 */
import crypto from 'node:crypto';
import {
  generateEphemeral,
  sign,
  keyFingerprint,
  PURPOSES,
  generateKey,
  checksum,
  precheckKey,
  pack,
  hkdf,
  seal,
  open,
  PROTOCOL_VERSION,
} from '../../../packages/core/src/index.js';
import { RavenError } from '../../../packages/core/src/errors.js';

const EXPIRY_MS = {
  hourly: 3600_000,
  daily: 86_400_000,
  weekly: 7 * 86_400_000,
  monthly: 30 * 86_400_000,
  lifetime: 10 * 365 * 86_400_000,
};

export function createLicenseService({ db, config, audit, identity }) {
  // ── pending handshakes (ephemeral, memory-only, TTL + cap) ──────
  /** @type {Map<string, {cp:string, eph:any, appId:number, slug:string, createdAt:number}>} */
  const pending = new Map();
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of pending) {
      if (now - v.createdAt > config.limits.handshakeTtlMs) pending.delete(k);
    }
    // hard cap: evict oldest
    while (pending.size > config.limits.maxPendingHandshakes) {
      const first = pending.keys().next().value;
      pending.delete(first);
    }
  }, 30_000);
  sweeper.unref?.();

  // Validation telemetry (count + last_validated_at) is coalesced: a device
  // that is already bound only bumps an in-memory counter, flushed every 2s
  // (and before stats/list reads). Device-slot writes stay synchronous.
  /** @type {Map<number, {n:number, ts:number}>} */
  const pendingCounts = new Map();
  const flushCountsStmt = db.prepare(
    'UPDATE licenses SET validation_count = validation_count + ?, last_validated_at = ? WHERE id = ?'
  );
  function bumpValidation(id, now) {
    const p = pendingCounts.get(id);
    if (p) { p.n += 1; p.ts = now; } else pendingCounts.set(id, { n: 1, ts: now });
  }
  function flushValidationCounts() {
    if (!pendingCounts.size) return;
    const entries = [...pendingCounts];
    pendingCounts.clear();
    try {
      for (const [id, p] of entries) flushCountsStmt.run(p.n, p.ts, id);
    } catch (err) {
      if (!/not open|closed/i.test(String(err?.message))) throw err; // shutdown: drop telemetry
    }
  }
  const countFlusher = setInterval(flushValidationCounts, 2000);
  countFlusher.unref?.();

  const q = {
    appBySlug: db.prepare('SELECT * FROM apps WHERE slug = ?'),
    appById: db.prepare('SELECT * FROM apps WHERE id = ?'),
    insertApp: db.prepare(
      `INSERT INTO apps (slug, name, key_prefix, key_check_salt, hwid_salt, sign_priv, sign_pub, created_at, default_devices)
       VALUES (?,?,?,?,?,?,?,?,?)`
    ),
    insertLicense: db.prepare(
      `INSERT INTO licenses (app_id, key, expiry_type, expires_at, max_devices, hwids, status, note, created_at, validation_count, customer_id)
       VALUES (?,?,?,?,?,?,'active',?, ?,0,?)`
    ),
    customerExists: db.prepare('SELECT 1 FROM customers WHERE id = ?'),
    licenseByKey: db.prepare('SELECT * FROM licenses WHERE app_id = ? AND key = ?'),
    licensesByApp: db.prepare('SELECT * FROM licenses WHERE app_id = ? ORDER BY id DESC LIMIT ?'),
    allLicenses: db.prepare('SELECT l.*, a.slug AS app_slug FROM licenses l JOIN apps a ON a.id = l.app_id ORDER BY l.id DESC LIMIT ?'),
    updateLicense: db.prepare('UPDATE licenses SET status = ?, hwids = ?, last_validated_at = ?, validation_count = validation_count + 1 WHERE id = ?'),
    setStatus: db.prepare('UPDATE licenses SET status = ? WHERE id = ?'),
    setHwids: db.prepare('UPDATE licenses SET hwids = ? WHERE id = ?'),
    // free-claim dedupe: active + unexpired + hwid bound (hwid is 64 hex —
    // no LIKE wildcards possible, JSON quotes anchor the match)
    freeClaimByHwid: db.prepare(
      `SELECT * FROM licenses WHERE app_id = ? AND note = 'free-claim'
       AND status = 'active' AND expires_at > ? AND hwids LIKE ? LIMIT 1`
    ),
    countLicenses: db.prepare('SELECT COUNT(*) AS n FROM licenses'),
    countActive: db.prepare("SELECT COUNT(*) AS n FROM licenses WHERE status='active' AND expires_at > ?"),
    apps: db.prepare('SELECT id, slug, name, status, key_prefix, created_at, default_devices FROM apps ORDER BY id'),
    nonceInsert: db.prepare('INSERT OR IGNORE INTO nonces (nonce, created_at) VALUES (?,?)'),
    nonceExists: db.prepare('SELECT 1 FROM nonces WHERE nonce = ?'),
    nonceCleanup: db.prepare('DELETE FROM nonces WHERE created_at < ?'),
  };

  // periodic nonce retention cleanup
  const nonceSweep = setInterval(() => {
    try { q.nonceCleanup.run(Date.now() - config.limits.nonceRetentionMs); } catch { /* keep serving */ }
  }, 300_000);
  nonceSweep.unref?.();

  // ── apps ────────────────────────────────────────────────────────
  function createApp({ name, slug, prefix = 'FOX', defaultDevices = 1 }) {
    if (typeof name !== 'string' || !name.trim() || name.length > 64) throw new RavenError('INVALID_FORMAT', 'app name invalid');
    const s = (slug || String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).slice(0, 48);
    if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(s)) throw new RavenError('INVALID_FORMAT', 'app slug invalid');
    if (!Number.isInteger(defaultDevices) || defaultDevices < 1 || defaultDevices > 64) throw new RavenError('INVALID_FORMAT', 'defaultDevices 1..64');
    const { privateKeyPem, publicKeyPem } = generateKeys();
    const keyPrefix = String(prefix).toUpperCase();
    try {
      // atomic pair: row + audit commit together (BUG-023 class)
      const id = db.tx(() => {
        const info = q.insertApp.run(
          s, name.trim(), keyPrefix,
          crypto.randomBytes(32), crypto.randomBytes(32),
          privateKeyPem, publicKeyPem, Date.now(), defaultDevices
        );
        const newId = Number(info.lastInsertRowid);
        audit.record('system', 'app.create', s, { id: newId, prefix: keyPrefix });
        return newId;
      });
      return { id, slug: s };
    } catch (e) {
      if (String(e.message || '').includes('UNIQUE')) throw new RavenError('INVALID_FORMAT', 'slug already exists');
      throw e;
    }
  }

  function generateKeys() {
    const { generateSigningKeys } = require_ecdsa();
    return generateSigningKeys();
  }

  // ── license issuance ────────────────────────────────────────────
  function issueKey({ slug, expiry = 'monthly', maxDevices, count = 1, note = '', customerId = null }) {
    const app = q.appBySlug.get(slug);
    if (!app) throw new RavenError('INVALID_FORMAT', 'unknown app');
    if (!EXPIRY_MS[expiry]) throw new RavenError('INVALID_FORMAT', 'unknown expiry');
    let cid = null;
    if (customerId !== undefined && customerId !== null) {
      cid = Number(customerId);
      if (!Number.isInteger(cid) || cid < 1 || !q.customerExists.get(cid)) {
        throw new RavenError('INVALID_FORMAT', 'unknown customer');
      }
    }
    const n = Math.min(Math.max(1, count | 0), 100);
    const md = Math.min(Math.max(1, (maxDevices ?? app.default_devices) | 0), 64);
    // atomic pair: batch insert + audit row commit together
    return db.tx(() => {
      const created = [];
      for (let i = 0; i < n; i++) {
        const { key, body, chk } = generateKey({ prefix: app.key_prefix, salt: app.key_check_salt });
        const expiresAt = Date.now() + EXPIRY_MS[expiry];
        const info = q.insertLicense.run(app.id, key, expiry, expiresAt, md, JSON.stringify([]), note || '', Date.now(), cid);
        created.push({ id: Number(info.lastInsertRowid), key, expiry_type: expiry, expires_at: expiresAt, max_devices: md, body, chk });
      }
      audit.record('admin', 'key.issue', slug, { count: n, expiry, customerId: cid });
      return created;
    });
  }

  function precheck(keyStr, app) {
    return precheckKey(keyStr, app.key_check_salt);
  }

  // ── handshake INIT ──────────────────────────────────────────────
  function handshakeInit({ slug, clientPub }) {
    if (!identity?.privateKeyPem) throw new RavenError('INVALID_ARGUMENT', 'server identity missing');
    const app = q.appBySlug.get(slug);
    if (!app || app.status !== 'active') throw new RavenError('INVALID_FORMAT', 'unknown app');
    if (typeof clientPub !== 'string' || clientPub.length < 32 || clientPub.length > 4096) {
      throw new RavenError('INVALID_FORMAT', 'bad client key');
    }
    const eph = generateEphemeral();
    const nonce = crypto.randomBytes(16).toString('hex');
    const transcript = { cp: clientPub, sp: eph.publicKeyB64, nonce, v: PROTOCOL_VERSION, app: slug };
    const authSig = sign(identity.privateKeyPem, PURPOSES.HANDSHAKE_AUTH, transcript);
    pending.set(nonce, { cp: clientPub, eph, appId: app.id, slug, createdAt: Date.now() });
    return { nonce, serverPub: eph.publicKeyB64, authSig, kid: keyFingerprint(identity.publicKeyPem), v: PROTOCOL_VERSION };
  }

  // ── handshake VERIFY ────────────────────────────────────────────
  function handshakeVerify({ nonce, box }) {
    if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) throw new RavenError('INVALID_FORMAT', 'bad nonce');
    const job = pending.get(nonce);
    if (!job) throw new RavenError('NONCE_REUSED', 'unknown or expired nonce');
    pending.delete(nonce); // single-use, delete BEFORE processing (fail-closed on retry)

    const app = q.appById.get(job.appId);
    if (!app || app.status !== 'active') throw new RavenError('INVALID_FORMAT', 'app unavailable');

    // derive directional keys (salt = nonce; context bound to app slug)
    const kC2S = job.eph.derive(job.cp, nonce, `FF1|dir|c2s|${app.slug}`);
    const kS2C = job.eph.derive(job.cp, nonce, `FF1|dir|s2c|${app.slug}`);

    // open request
    let req;
    try {
      const json = open(kC2S, box, `FF1|${nonce}|c2s`).toString('utf8');
      req = JSON.parse(json);
    } catch (e) {
      if (e instanceof RavenError) throw e;
      throw new RavenError('INVALID_FORMAT', 'bad payload');
    }
    if (!req || typeof req.key !== 'string' || typeof req.hwid !== 'string') {
      throw new RavenError('INVALID_FORMAT', 'payload fields missing');
    }
    // hwid format gate BEFORE the license lookup (plan §B4 step3 — a malformed
    // device id fails closed without a DB read or any binding mutation).
    if (!/^[0-9a-f]{64}$/.test(req.hwid)) {
      throw new RavenError('INVALID_FORMAT', 'bad hwid');
    }

    // 1. offline-format precheck (HMAC, timing-safe)
    const pc = precheck(req.key, app);
    if (!pc.ok) throw new RavenError(pc.reason === 'HMAC_CHECK_FAILED' ? 'HMAC_CHECK_FAILED' : 'INVALID_FORMAT', 'key rejected');

    // 2. license lookup + policy
    const lic = q.licenseByKey.get(app.id, req.key);
    if (!lic) throw new RavenError('INVALID_KEY', 'no such license');
    if (lic.status !== 'active') throw new RavenError('LICENSE_' + lic.status.toUpperCase(), 'license not active');
    const now = Date.now();
    if (lic.expires_at <= now) throw new RavenError('EXPIRED', 'license expired');

    // 3. device binding (max_devices slots, first-come)
    let hwids;
    try { hwids = JSON.parse(lic.hwids); } catch { hwids = []; }
    if (!Array.isArray(hwids)) hwids = [];
    const idx = hwids.indexOf(req.hwid);
    if (idx === -1 && hwids.length >= lic.max_devices) {
      throw new RavenError('DEVICE_LIMIT', 'device limit reached');
    }

    // 4. persistent single-use nonce (survives restart → replay cache)
    const ins = q.nonceInsert.run(nonce, now);
    if (Number(ins.changes) === 0) throw new RavenError('NONCE_REUSED', 'nonce already used');

    // 5. bind hwid if new slot (device-slot write is immediate);
    //    repeat validations only bump the coalesced counter
    if (idx === -1) {
      hwids.push(req.hwid);
      q.updateLicense.run(lic.status, JSON.stringify(hwids), now, lic.id);
    } else {
      bumpValidation(lic.id, now);
    }

    // 6. signed response envelope (per-app key)
    const ttlH = Math.max(1, Math.floor((lic.expires_at - now) / 3600_000));
    const payload = {
      nonce, key: req.key, hwid: req.hwid, app: app.slug,
      exp: lic.expires_at, iat: now, ttlHours: Math.min(ttlH, 168), v: PROTOCOL_VERSION,
    };
    const env = pack(app.sign_priv, PURPOSES.LICENSE_RES, payload, keyFingerprint(app.sign_pub));
    const sealed = seal(kS2C, JSON.stringify(env), `FF1|${nonce}|s2c`);

    audit.recordDeferred('client', 'license.validate', app.slug, { key: req.key.slice(0, 12) + '…' });
    return { box: sealed, kid: keyFingerprint(app.sign_pub) };
  }

  // ── simple plaintext validate (TLS-terminated deployments, SDK fallback) ──
  function simpleValidate({ slug, key, hwid }) {
    // Pure input gates FIRST — malformed input must never touch the DB
    // (plan §B4 step3: hwid format gate before any query; zero-query fail).
    if (typeof slug !== 'string' || typeof key !== 'string' || typeof hwid !== 'string'
        || !/^[0-9a-f]{64}$/.test(hwid)) {
      throw new RavenError('INVALID_FORMAT', 'fields invalid');
    }
    const app = q.appBySlug.get(slug);
    // same gate as handshakeInit/Verify — federation may disable an app
    // (UPDATE apps SET status=…) and every channel must honor it (BUG-003)
    if (!app || app.status !== 'active') throw new RavenError('INVALID_FORMAT', 'unknown app');
    const pc = precheck(key, app);
    if (!pc.ok) throw new RavenError(pc.reason === 'HMAC_CHECK_FAILED' ? 'HMAC_CHECK_FAILED' : 'INVALID_FORMAT', 'key rejected');
    const lic = q.licenseByKey.get(app.id, key);
    if (!lic) throw new RavenError('INVALID_KEY', 'no such license');
    if (lic.status !== 'active') throw new RavenError('LICENSE_' + lic.status.toUpperCase(), 'not active');
    const now = Date.now();
    if (lic.expires_at <= now) throw new RavenError('EXPIRED', 'expired');
    // mirror handshakeVerify: corrupted/non-array hwids → treat as empty (BUG-004)
    let hwids = [];
    try { hwids = JSON.parse(lic.hwids); } catch { hwids = []; }
    if (!Array.isArray(hwids)) hwids = [];
    if (!hwids.includes(hwid) && hwids.length >= lic.max_devices) {
      throw new RavenError('DEVICE_LIMIT', 'device limit reached');
    }
    if (!hwids.includes(hwid)) {
      hwids.push(hwid);
      q.updateLicense.run(lic.status, JSON.stringify(hwids), now, lic.id);
    } else {
      bumpValidation(lic.id, now);
    }
    audit.recordDeferred('client', 'license.validate-simple', app.slug, { key: key.slice(0, 12) + '…' });
    // signature covers exactly the documented payload (api.md) — a verifier
    // only receives payload+signature+pub, so they must verify `payload` (BUG-006)
    const payload = {
      key, hwid, app: app.slug, exp: lic.expires_at, iat: now,
      ttlHours: Math.min(168, Math.max(1, Math.floor((lic.expires_at - now) / 3600_000))),
      v: PROTOCOL_VERSION,
    };
    return {
      valid: true,
      payload,
      signature: sign(app.sign_priv, PURPOSES.LICENSE_RES, payload),
      pub: app.sign_pub,
    };
  }

  // ── P8.7 / H2 — keyless activation ─────────────────────────────
  // Policy per app (admin CRM toggle):
  //   off        → keyless activate rejected (default, fail-closed)
  //   fingerprint→ every device self-grants by HWID (the device IS the key)
  //   first-run  → device must have completed ONE normal key activation;
  //                afterwards it re-grants offline by HWID only
  const KEYLESS_MODES = new Set(['off', 'fingerprint', 'first-run']);

  function keylessLicenseKey(app, hwid) {
    // deterministic per (app, hwid), valid KEY_RE shape so a client may even
    // re-validate it through /v1/validate (checksum = keyfmt HMAC)
    const body = crypto.createHmac('sha256', app.key_check_salt)
      .update('keyless:' + hwid)
      .digest('hex').slice(0, 16).toUpperCase();
    const chk = checksum(app.key_prefix, body, app.key_check_salt);
    return `${app.key_prefix}-${body}-${chk}`;
  }

  function grantFor(app, lic, now) {
    // payload shape mirrors simpleValidate — verifiers treat both identically
    const payload = {
      key: lic.key, hwid: null, app: app.slug, exp: lic.expires_at, iat: now,
      ttlHours: Math.min(168, Math.max(1, Math.floor((lic.expires_at - now) / 3600_000))),
      v: PROTOCOL_VERSION,
    };
    return {
      valid: true,
      payload,
      signature: sign(app.sign_priv, PURPOSES.LICENSE_RES, payload),
      pub: app.sign_pub,
    };
  }

  function keylessActivate({ slug, hwid }) {
    const app = q.appBySlug.get(slug);
    if (!app || app.status !== 'active') throw new RavenError('INVALID_FORMAT', 'unknown app');
    if (typeof hwid !== 'string' || !/^[0-9a-f]{64}$/.test(hwid)) {
      throw new RavenError('INVALID_FORMAT', 'fields invalid');
    }
    const mode = KEYLESS_MODES.has(app.keyless) ? app.keyless : 'off';
    if (mode === 'off') {
      audit.recordDeferred('client', 'license.keyless-rejected', app.slug, { mode });
      throw new RavenError('FORBIDDEN', 'keyless disabled for this app');
    }

    const now = Date.now();

    if (mode === 'fingerprint') {
      const key = keylessLicenseKey(app, hwid);
      let lic = q.licenseByKey.get(app.id, key);
      if (!lic) {
        const expiresAt = now + EXPIRY_MS.monthly;
        const info = q.insertLicense.run(
          app.id, key, 'monthly', expiresAt, 1,
          JSON.stringify([hwid]), 'keyless:fingerprint', now, null,
        );
        lic = q.licenseByKey.get(app.id, key);
        if (!lic) throw new RavenError('INVALID_FORMAT', 'keyless grant failed');
        void info;
        audit.record('server', 'license.keyless-fingerprint', app.slug, { hwid: hwid.slice(0, 12) + '…' });
      } else {
        if (lic.status !== 'active') throw new RavenError('LICENSE_' + lic.status.toUpperCase(), 'not active');
        if (lic.expires_at <= now) throw new RavenError('EXPIRED', 'expired');
        let hwids = [];
        try { hwids = JSON.parse(lic.hwids); } catch { hwids = []; }
        if (!Array.isArray(hwids)) hwids = [];
        if (!hwids.includes(hwid)) {
          if (hwids.length >= lic.max_devices) throw new RavenError('DEVICE_LIMIT', 'device limit reached');
          hwids.push(hwid);
          q.updateLicense.run(lic.status, JSON.stringify(hwids), now, lic.id);
        } else {
          bumpValidation(lic.id, now);
        }
        audit.recordDeferred('client', 'license.keyless-fingerprint', app.slug, { hwid: hwid.slice(0, 12) + '…' });
      }
      return grantFor(app, lic, now);
    }

    // mode === 'first-run' — device must already be bound by a NORMAL key activation
    const bound = db.prepare(
      'SELECT * FROM licenses WHERE app_id = ? AND hwids LIKE ? ORDER BY id DESC LIMIT 1',
    ).get(app.id, `%%"${hwid}"%`);
    if (!bound) {
      audit.recordDeferred('client', 'license.keyless-first-run-blocked', app.slug, {});
      throw new RavenError('FORBIDDEN', 'first-run: activate once with a license key');
    }
    if (bound.status !== 'active') throw new RavenError('LICENSE_' + bound.status.toUpperCase(), 'not active');
    if (bound.expires_at <= now) throw new RavenError('EXPIRED', 'expired');
    bumpValidation(bound.id, now);
    audit.recordDeferred('client', 'license.keyless-first-run', app.slug, { hwid: hwid.slice(0, 12) + '…' });
    return grantFor(app, bound, now);
  }

  function setKeylessPolicy({ slug, mode, actor = 'admin' }) {
    const app = q.appBySlug.get(slug);
    if (!app) throw new RavenError('NOT_FOUND', 'app not found');
    if (!KEYLESS_MODES.has(mode)) throw new RavenError('INVALID_FORMAT', 'mode must be off|fingerprint|first-run');
    db.tx(() => {
      const info = db.prepare('UPDATE apps SET keyless = ? WHERE id = ?').run(mode, app.id);
      if (info.changes === 0) throw new RavenError('NOT_FOUND', 'app not found');
      audit.record(actor, 'app.keyless', slug, { mode, from: app.keyless });
    });
    return { slug, keyless: mode };
  }

  // ── free claim ("get key" for learners; owner-controlled opt-in) ──
  const FREE_CLAIM_MODES = new Set(['off', 'open']);

  /** Owner toggle — default 'off' (fail-closed), every change audited. */
  function setFreeClaim({ slug, mode, actor = 'admin' }) {
    const app = q.appBySlug.get(slug);
    if (!app) throw new RavenError('NOT_FOUND', 'app not found');
    if (!FREE_CLAIM_MODES.has(mode)) throw new RavenError('INVALID_FORMAT', 'mode must be off|open');
    db.tx(() => {
      const info = db.prepare('UPDATE apps SET free_claim = ? WHERE id = ?').run(mode, app.id);
      if (info.changes === 0) throw new RavenError('NOT_FOUND', 'app not found');
      audit.record(actor, 'app.free-claim', slug, { mode, from: app.free_claim });
    });
    return { slug, freeClaim: mode };
  }

  /**
   * Public claim → free key. Owner-benefit economics (docs/PLAN-OBF-MAX §C):
   *  - opt-in per app (unknown slug AND closed app both → FORBIDDEN: no
   *    slug enumeration), HWID required → device-locked from birth
   *  - expiry=daily, maxDevices=1, note='free-claim' → short-lived,
   *    unshareable, visibly marked, revocable via POST /keys/:id/status
   *  - idempotent per (app, hwid): an active free key is RE-RETURNED,
   *    never stacked → re-claiming farms nothing
   *  - per-IP sliding-window limit lives in the route (validate.js)
   *  - audit `key.claim` records a hwid prefix + hashed ip (no raw PII)
   */
  function claimFreeKey({ slug, hwid, ip = '' }) {
    if (typeof slug !== 'string' || !slug || slug.length > 48) {
      throw new RavenError('INVALID_FORMAT', 'slug invalid');
    }
    if (typeof hwid !== 'string' || !/^[0-9a-f]{64}$/.test(hwid)) {
      throw new RavenError('INVALID_FORMAT', 'hwid must be 64 hex chars');
    }
    const app = q.appBySlug.get(slug);
    // uniform 403 for unknown/inactive/closed → no slug probing
    if (!app || app.status !== 'active' || app.free_claim !== 'open') {
      throw new RavenError('FORBIDDEN', 'free claim disabled');
    }
    const now = Date.now();
    // idempotent per device: same hwid → SAME key (no stacking)
    const existing = q.freeClaimByHwid.get(app.id, now, `%"${hwid}"%`);
    if (existing) {
      return { key: existing.key, expiry_type: existing.expiry_type, expires_at: existing.expires_at, reused: true };
    }
    return db.tx(() => {
      const { key } = generateKey({ prefix: app.key_prefix, salt: app.key_check_salt });
      const expiresAt = now + EXPIRY_MS.daily;
      q.insertLicense.run(app.id, key, 'daily', expiresAt, 1, JSON.stringify([hwid]), 'free-claim', now, null);
      audit.record('client', 'key.claim', slug, {
        hwid: hwid.slice(0, 12),
        ip: crypto.createHash('sha256').update(String(ip)).digest('hex').slice(0, 12),
      });
      return { key, expiry_type: 'daily', expires_at: expiresAt, reused: false };
    });
  }

  function stats() {
    flushValidationCounts();
    const now = Date.now();
    return {
      total: q.countLicenses.get().n,
      active: q.countActive.get(now).n,
      apps: q.apps.all().length,
    };
  }

  function listLicenses(slug, limit = 200) {
    flushValidationCounts();
    if (slug) {
      const app = q.appBySlug.get(slug);
      if (!app) throw new RavenError('INVALID_FORMAT', 'unknown app');
      return q.licensesByApp.all(app.id, Math.min(limit, 500));
    }
    return q.allLicenses.all(Math.min(limit, 500));
  }

  return {
    createApp, issueKey, handshakeInit, handshakeVerify, simpleValidate,
    keylessActivate, setKeylessPolicy,
    setFreeClaim, claimFreeKey,
    stats, listLicenses, precheck,
    listApps: () => q.apps.all(),
    getApp: (slug) => q.appBySlug.get(slug),
    // missing id → NOT_FOUND (404) instead of phantom {ok:true} + fake audit (BUG-005)
    setStatus: (id, status) => {
      db.tx(() => {
        const info = q.setStatus.run(status, id);
        if (info.changes === 0) throw new RavenError('NOT_FOUND', 'license not found');
        audit.record('admin', 'license.status', String(id), { status });
      });
    },
    resetHwid: (id) => {
      db.tx(() => {
        const info = q.setHwids.run(JSON.stringify([]), id);
        if (info.changes === 0) throw new RavenError('NOT_FOUND', 'license not found');
        audit.record('admin', 'license.reset-hwid', String(id));
      });
    },
    _pending: pending,
  };
}

// avoid circular import issues (core is pure ESM, static import is fine — kept function for clarity)
import { generateSigningKeys as _gsk } from '../../../packages/core/src/ecdsa.js';
function require_ecdsa() { return { generateSigningKeys: _gsk }; }
