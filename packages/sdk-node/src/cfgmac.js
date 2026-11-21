/**
 * FoxForge config integrity MAC — couples embedded license config fields.
 * Protects delivered artifacts against naive single-field patching
 * (swap slug/publicKey/checkSalt): attacker must recompute the MAC over the
 * exact serialized config, which trips audit/expectation mismatches downstream.
 * Key = HKDF-SHA256(checkSalt, "foxforge-cfg-v1") — same material the artifact
 * already carries; this is tamper-EVIDENCE, not secrecy (documented).
 */
import crypto from 'node:crypto';
import { hkdf } from '../../core/src/index.js';

function baseCfg(cfg) {
  const { cfgMac: _drop, ...rest } = cfg;
  return rest;
}

export function cfgMac(cfg) {
  if (!cfg || typeof cfg.checkSalt !== 'string') throw new Error('cfgMac: checkSalt required');
  const key = hkdf(Buffer.from(cfg.checkSalt, 'hex'), 'foxforge-cfg-v1', '', 32);
  return crypto.createHmac('sha256', key).update(JSON.stringify(baseCfg(cfg))).digest('hex');
}

/** @returns {boolean} true when cfgMac present and valid */
export function verifyCfgMac(cfg) {
  if (!cfg || typeof cfg.cfgMac !== 'string' || typeof cfg.checkSalt !== 'string') return false;
  let expect;
  try { expect = cfgMac(cfg); } catch { return false; }
  if (expect.length !== cfg.cfgMac.length) return false;
  // constant-time compare
  let diff = 0;
  for (let i = 0; i < expect.length; i++) diff |= expect.charCodeAt(i) ^ cfg.cfgMac.charCodeAt(i);
  return diff === 0;
}
