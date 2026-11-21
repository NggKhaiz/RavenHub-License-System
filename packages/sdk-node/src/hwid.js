/**
 * FoxForge Node SDK — hardware fingerprint (app-scoped via per-app HMAC salt).
 * Only the derived hash ever leaves the device. Stability > entropy:
 * components chosen to survive reboot (no PIDs, no timestamps).
 */
import os from 'node:os';
import fs from 'node:fs';
import { deriveHwid } from '../../core/src/index.js';

/** Collect stable machine components (best-effort per platform). */
export function collectComponents() {
  const comps = {
    platform: process.platform,
    arch: process.arch,
    host: os.hostname().slice(0, 64),
  };
  // machine id (linux) — most stable
  try {
    if (process.platform === 'linux' && fs.existsSync('/etc/machine-id')) {
      comps.mid = fs.readFileSync('/etc/machine-id', 'utf8').trim().slice(0, 64);
    }
  } catch { /* optional */ }
  // windows machine guid
  try {
    if (process.platform === 'win32') {
      // avoid shelling out; fall back to MAC set below
    }
  } catch { /* optional */ }
  // CPU model
  try {
    const cpus = os.cpus();
    if (cpus.length > 0) comps.cpu = cpus[0].model.trim().slice(0, 96);
    comps.cores = cpus.length;
  } catch { /* optional */ }
  // MAC addresses (sorted, first 3 non-internal)
  try {
    const ifs = os.networkInterfaces();
    const macs = Object.values(ifs)
      .flat()
      .filter((i) => i && i.mac && i.mac !== '00:00:00:00:00:00')
      .map((i) => i.mac)
      .sort()
      .slice(0, 3);
    if (macs.length) comps.macs = macs.join(',');
  } catch { /* optional */ }
  // home dir tail (user-scoped machines without machine-id)
  try {
    comps.home = Buffer.from(os.homedir()).toString('base64url').slice(-24);
  } catch { /* optional */ }
  return comps;
}

/** @param {Buffer|string} salt per-app hwid salt (embedded at protect time) */
export function deviceHwid(salt) {
  return deriveHwid(collectComponents(), salt);
}
