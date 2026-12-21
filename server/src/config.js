/**
 * FoxForge server — strict configuration (fail-closed on any invalid value).
 * Secrets: env override → data/secrets.json → auto-generate on first boot (chmod 600).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ENV = process.env;

function int(name, def, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = ENV[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`[config] ${name} must be an integer in ${min}..${max}`);
  }
  return n;
}

function str(name, def, { max = 4096 } = {}) {
  const raw = ENV[name];
  if (raw === undefined || raw === '') return def;
  if (raw.length > max) throw new Error(`[config] ${name} too long`);
  return raw;
}

function oneOf(name, def, allowed) {
  const raw = ENV[name] || def;
  if (!allowed.includes(raw)) throw new Error(`[config] ${name} must be one of ${allowed.join('|')}`);
  return raw;
}

/** ── secrets at rest: AES-256-GCM sealed with machine key (.ffmaster) ──
 * File format v2: { v:2, salt, iv, ct, tag } — key = HKDF-SHA256(.ffmaster, salt, "foxforge-secrets-v2").
 * Legacy plaintext JSON (v-less object) is transparently re-sealed on load.
 * Fail-closed: sealed file without .ffmaster → refuse to boot.
 */
function masterPath(dataDir) { return path.join(dataDir, '.ffmaster'); }

function loadOrCreateMaster(dataDir) {
  const p = masterPath(dataDir);
  if (fs.existsSync(p)) {
    const raw = fs.readFileSync(p);
    if (raw.length !== 32) {
      throw new Error('[config] data/.ffmaster corrupt (need 32 bytes) — refusing to boot');
    }
    return raw;
  }
  const k = crypto.randomBytes(32);
  fs.writeFileSync(p, k, { mode: 0o600 });
  try { fs.chmodSync(p, 0o600); } catch { /* win */ }
  return k;
}

function sealSecrets(obj, master) {
  const salt = crypto.randomBytes(16);
  const key = Buffer.from(crypto.hkdfSync('sha256', master, salt, 'foxforge-secrets-v2', 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from('FF1|secrets|v2', 'utf8'));
  const pt = Buffer.from(JSON.stringify(obj), 'utf8');
  const ct = Buffer.concat([c.update(pt), c.final()]);
  const out = {
    v: 2,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    ct: ct.toString('base64'),
    tag: c.getAuthTag().toString('base64'),
  };
  return JSON.stringify(out, null, 2);
}

function openSecrets(raw, master) {
  let box;
  try { box = JSON.parse(raw); } catch {
    throw new Error('[config] data/secrets.json corrupt — refusing to boot (fail-closed)');
  }
  if (!box || box.v !== 2) return { secrets: box, sealed: false };
  const salt = Buffer.from(box.salt, 'base64');
  const key = Buffer.from(crypto.hkdfSync('sha256', master, salt, 'foxforge-secrets-v2', 32));
  const c = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  c.setAAD(Buffer.from('FF1|secrets|v2', 'utf8'));
  c.setAuthTag(Buffer.from(box.tag, 'base64'));
  try {
    const pt = Buffer.concat([c.update(Buffer.from(box.ct, 'base64')), c.final()]);
    return { secrets: JSON.parse(pt.toString('utf8')), sealed: true };
  } catch {
    throw new Error('[config] data/secrets.json failed AEAD open (tamper/wrong master) — refusing to boot');
  }
}

/** Decrypt/read persisted secrets (for tools & tests). */
export function readSecrets(dataDir) {
  const file = path.join(dataDir, 'secrets.json');
  if (!fs.existsSync(file)) return null;
  const master = loadOrCreateMaster(dataDir);
  const { secrets } = openSecrets(fs.readFileSync(file, 'utf8'), master);
  return secrets;
}

/** Load or create persisted secrets (never logged, never committed). */
function loadSecrets(dataDir, generateIdentity) {
  const file = path.join(dataDir, 'secrets.json');
  let secrets = {};
  let dirty = false;
  if (fs.existsSync(file)) {
    const master = loadOrCreateMaster(dataDir);
    const r = openSecrets(fs.readFileSync(file, 'utf8'), master);
    secrets = r.secrets || {};
    if (!r.sealed) dirty = true; // legacy plaintext → re-seal now
    if (secrets === null || typeof secrets !== 'object' || Array.isArray(secrets)) {
      throw new Error('[config] data/secrets.json corrupt — refusing to boot (fail-closed)');
    }
  }
  const need = (k, gen) => {
    if (typeof secrets[k] === 'string' && secrets[k].length >= 32) return;
    secrets[k] = gen();
    dirty = true;
  };
  need('jwtSecret', () => crypto.randomBytes(32).toString('hex'));
  need('sessionPepper', () => crypto.randomBytes(32).toString('hex'));
  if (generateIdentity && !secrets.identity) {
    secrets.identity = generateIdentity();
    dirty = true;
  }
  if (dirty || fs.existsSync(file)) {
    // always persist sealed (covers legacy migration + new fields)
    const master = loadOrCreateMaster(dataDir);
    fs.writeFileSync(file, sealSecrets(secrets, master), { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch { /* best effort on win */ }
  }
  return { secrets, secretsFile: file };
}

export function loadConfig({ withIdentity = true } = {}) {
  const root = path.resolve(ENV.RAVEN_ROOT || process.cwd());
  const dataDir = path.resolve(root, str('DATA_DIR', './data'));
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  const mode = oneOf('MODE', 'central', ['central', 'node']);
  const config = {
    root,
    dataDir,
    mode,
    env: oneOf('NODE_ENV', 'development', ['development', 'production', 'test']),
    host: str('HOST', '0.0.0.0'),
    port: int('PORT', 5000, { min: 1, max: 65535 }),
    dbPath: path.resolve(root, str('DB_PATH', './data/foxforge.db')),

    // load-shedding budgets (defaults safe for Render free 512MB)
    limits: Object.freeze({
      rateGlobalPerMin: int('RATE_LIMIT_GLOBAL', 300, { min: 10, max: 1_000_000 }),
      rateIpPerMin: int('RATE_LIMIT_IP', 60, { min: 1, max: 1_000_000 }),
      rateAuthPerMin: int('RATE_LIMIT_AUTH', 10, { min: 1, max: 1000 }),
      rateValidatePerMin: int('RATE_LIMIT_VALIDATE', 120, { min: 1, max: 1_000_000 }),
      jsonBodyBytes: int('JSON_BODY_LIMIT', 65536, { min: 1024, max: 1_048_576 }),
      handshakeTtlMs: int('HANDSHAKE_TTL_MS', 300000, { min: 10_000, max: 900_000 }),
      jwtTtlSec: int('JWT_TTL_SEC', 900, { min: 60, max: 86_400 }),
      refreshTtlSec: int('REFRESH_TTL_SEC', 604800, { min: 3600, max: 7_776_000 }),
      nonceRetentionMs: int('NONCE_RETENTION_MS', 3_600_000, { min: 60_000, max: 86_400_000 }),
      maxPendingHandshakes: int('MAX_PENDING_HANDSHAKES', 5000, { min: 100, max: 100_000 }),
      rateFedPerMin: int('RATE_LIMIT_FED', 60, { min: 1, max: 1_000_000 }),
      buildQueueMax: int('BUILD_QUEUE_MAX', 10, { min: 1, max: 100 }),
      // P7: persistent build worker releases its engine memory after idle —
      // keeps steady-state RSS ≤120MB (§2.3) while staying warm under load.
      buildWorkerIdleMs: int('BUILD_WORKER_IDLE_MS', 60_000, { min: 1000, max: 3_600_000 }),
      buildSourceMax: int('BUILD_SOURCE_MAX', 262144, { min: 1024, max: 1_048_576 }),
    }),
    // federation (MODE=node pulls from central in batches — never overloads it)
    fed: Object.freeze({
      centralUrl: str('FED_CENTRAL_URL', '').replace(/\/+$/, ''),
      nodeId: str('FED_ID', ''),
      secret: str('FED_SECRET', ''),
      slug: str('FED_SLUG', ''),
      intervalMs: int('SYNC_INTERVAL_MS', 0, { min: 0, max: 3_600_000 }),
    }),
    publicBase: str('PUBLIC_BASE', '').replace(/\/+$/, ''),
  };

  // production hardening checks
  if (config.env === 'production') {
    if (ENV.PORT === undefined) { /* render injects PORT — ok */ }
    // PLAN-MAX-HARDEN B5: env-provided secrets must be strong — fail-closed
    // boot (secrets-file values are random32-byte hex → always pass).
    // Never echo the value, only its length.
    for (const name of ['JWT_SECRET', 'SESSION_PEPPER']) {
      const v = ENV[name];
      if (v !== undefined && v !== '' && String(v).length < 32) {
        throw new Error(`${name} must be at least 32 characters when NODE_ENV=production (got ${String(v).length})`);
      }
    }
  }

  const { secrets, secretsFile } = loadSecrets(dataDir, withIdentity ? () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    return {
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      createdAt: Date.now(),
    };
  } : null);

  return Object.freeze({
    ...config,
    secretsFile,
    jwtSecret: ENV.JWT_SECRET || secrets.jwtSecret,
    // HMAC key anchoring the audit hash chain (defense: DB-only attacker can't rehash history)
    auditKey: Buffer.from(
      crypto.hkdfSync('sha256', Buffer.from(ENV.JWT_SECRET || secrets.jwtSecret, 'hex'), '', 'foxforge-audit-v1', 32)
    ).toString('hex'),
    sessionPepper: ENV.SESSION_PEPPER || secrets.sessionPepper,
    identity: secrets.identity || null,
  });
}
