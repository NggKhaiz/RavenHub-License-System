/**
 * FoxForge Node SDK — license client (FF1).
 *
 * Embedded into protected artifacts by the engine. Order of trust:
 *   1. local key format + HMAC precheck  (0 network, anti brute-force)
 *   2. offline encrypted cache           (rollback-protected, HWID-bound)
 *   3. full FF1 handshake                (ECDH + AEAD + ECDSA per-app key)
 *
 * Config is injected at protect time:
 *   { v:1, slug, apiBase, checkSalt, hwidSalt, publicKey, keyPrefix }
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  generateEphemeral, precheckKey, pack, unpack, seal, open,
  PURPOSES, PROTOCOL_VERSION, keyFingerprint,
} from '../../core/src/index.js';
import { deviceHwid } from './hwid.js';
import { saveCache, loadCache, wipe } from './cache.js';
import { verifyCfgMac } from './cfgmac.js';

export class LicenseError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'LicenseError';
    this.code = code;
  }
}

const hex = (b) => Buffer.from(b, 'base64').toString('hex');

/** Minimal HTTP JSON with timeout (no fetch dependency edge cases on old node). */
async function httpJson(url, { method = 'POST', body, timeoutMs = 8000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    return { status: res.status, data };
  } finally {
    clearTimeout(t);
  }
}

function memory() {
  try { return fs.readFileSync(path.join(os.homedir(), '.foxforge', 'license'), 'utf8').trim(); } catch { return null; }
}

function storeKey(key) {
  try {
    const p = path.join(os.homedir(), '.foxforge');
    fs.mkdirSync(p, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(p, 'license'), key + '\n', { mode: 0o600 });
  } catch { /* non-fatal */ }
}

/**
 * Validate license (never throws for expected failures when throwOnFail=false).
 * @returns {Promise<{ok:true, payload:object, hwid:string} | {ok:false, reason:string}>}
 */
export async function validateLicense(cfg, opts = {}) {
  const required = ['slug', 'apiBase', 'checkSalt', 'hwidSalt', 'publicKey'];
  for (const k of required) {
    if (!cfg || !cfg[k]) return { ok: false, reason: 'CONFIG_INCOMPLETE' };
  }
  if (cfg.v !== 1) return { ok: false, reason: 'CONFIG_VERSION' };
  // config tamper evidence (required for artifacts via requireCfgMac)
  if (cfg.cfgMac) {
    if (!verifyCfgMac(cfg)) return { ok: false, reason: 'CONFIG_TAMPERED' };
  } else if (opts.requireCfgMac) {
    return { ok: false, reason: 'CONFIG_TAMPERED' };
  }

  const hwid = deviceHwid(Buffer.from(cfg.hwidSalt, 'hex'));
  const key = opts.key || cfg.key || process.env.FOXFORGE_LICENSE_KEY || memory();
  if (!key) return { ok: false, reason: 'NO_KEY' };

  // 1. offline precheck
  const pc = precheckKey(key, Buffer.from(cfg.checkSalt, 'hex'));
  if (!pc.ok) return { ok: false, reason: pc.reason };

  // 2. offline cache
  const cachePath = opts.cachePath || path.join(opts.workDir || process.cwd(), '.foxforge-cache');
  const cached = loadCache(cachePath, { hwid, slug: cfg.slug });
  if (cached && cached.key === key) {
    if (verifyEnvelopeShape(cfg, cached)) return { ok: true, payload: cached, hwid, offline: true };
  }

  // 3. online FF1 handshake
  try {
    const payload = await handshake(cfg, { key, hwid, cachePath });
    if (payload.key === key) return { ok: true, payload, hwid, offline: false };
    wipe(cachePath);
    return { ok: false, reason: 'KEY_MISMATCH' };
  } catch (e) {
    if (process.env.FF_DEBUG) console.error('[ff-debug]', e);
    const code = typeof e?.code === 'string' ? e.code
      : (e?.name === 'AbortError' || String(e?.message).includes('abort')) ? 'TIMEOUT'
      : (e?.cause?.code && typeof e.cause.code === 'string') ? e.cause.code : 'NETWORK';
    return { ok: false, reason: code };
  }
}

function verifyEnvelopeShape(cfg, payload) {
  // structural sanity of cached payload (signature was verified at save-time
  // and cache is AEAD-sealed with hwid-derived key — see cache.js)
  return (
    payload &&
    typeof payload.exp === 'number' &&
    typeof payload.nonce === 'string' &&
    payload.app === cfg.slug
  );
}

async function handshake(cfg, { key, hwid, cachePath }) {
  const client = generateEphemeral();
  const initUrl = `${cfg.apiBase.replace(/\/$/, '')}/api/v1/handshake/init`;
  const init = await httpJson(initUrl, { body: { v: PROTOCOL_VERSION, slug: cfg.slug, clientPub: client.publicKeyB64 } });
  if (init.status !== 200 || !init.data?.nonce) {
    throw new LicenseError(init.data?.error || 'INIT_FAILED', 'handshake init failed');
  }
  const { nonce, serverPub, authSig, kid } = init.data;

  // transcript auth (server identity embedded at protect time? — no: server identity
  // key is fetched pinned via cfg.serverIdentity when provided; otherwise the
  // channel relies on TLS + per-app response signature below).
  if (cfg.serverIdentity) {
    const transcript = { cp: client.publicKeyB64, sp: serverPub, nonce, v: PROTOCOL_VERSION, app: cfg.slug };
    const ok = verifyTranscript(cfg.serverIdentity, transcript, authSig);
    if (!ok) throw new LicenseError('MITM', 'server transcript auth failed');
  }

  const kC2S = client.derive(serverPub, nonce, `FF1|dir|c2s|${cfg.slug}`);
  const kS2C = client.derive(serverPub, nonce, `FF1|dir|s2c|${cfg.slug}`);
  const box = seal(kC2S, JSON.stringify({ key, hwid }), `FF1|${nonce}|c2s`);

  const vr = await httpJson(`${cfg.apiBase.replace(/\/$/, '')}/api/v1/handshake/verify`, {
    body: { v: PROTOCOL_VERSION, nonce, box },
  });
  if (vr.status !== 200 || !vr.data?.box) {
    throw new LicenseError(vr.data?.error || 'VERIFY_FAILED', 'handshake verify failed');
  }

  const envJson = open(kS2C, vr.data.box, `FF1|${nonce}|s2c`).toString('utf8');
  const env = JSON.parse(envJson);
  // per-app public key pinned in config — this is the real trust anchor
  const payload = unpack(cfg.publicKey, env, { purpose: PURPOSES.LICENSE_RES, kid: vr.data.kid });

  if (payload.nonce !== nonce || payload.hwid !== hwid || payload.app !== cfg.slug) {
    wipe(cachePath);
    throw new LicenseError('PAYLOAD_MISMATCH', 'response payload inconsistent');
  }
  saveCache(cachePath, { payload, hwid, slug: cfg.slug });
  return payload;
}

function verifyTranscript(identityPem, transcript, sig) {
  // reuse core verify via envelope-free raw: domain purpose HANDSHAKE_AUTH
  const { verify } = requireVerify();
  return verify(identityPem, PURPOSES.HANDSHAKE_AUTH, transcript, sig);
}

// static import is available; helper keeps handshake() readable
import { verify as _verify } from '../../core/src/ecdsa.js';
function requireVerify() { return { verify: _verify }; }

/**
 * Enforce at process top — exits(1) on failure (fail-closed, minimal leak).
 * Returns payload on success.
 */
export async function enforceLicense(cfg, opts = {}) {
  const res = await validateLicense(cfg, opts);
  if (!res.ok) {
    const quiet = opts.quiet !== false;
    if (!quiet) console.error(`[license] denied: ${res.reason}`);
    if (opts.exitOnFail !== false) process.exit(1);
    throw new LicenseError(res.reason, 'license denied');
  }
  return res.payload;
}

export { deviceHwid, wipe };
export default { validateLicense, enforceLicense, deviceHwid, LicenseError };
