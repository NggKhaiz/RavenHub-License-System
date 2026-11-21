/**
 * FoxForge Node SDK — encrypted offline license cache.
 * - Key derived from HWID (cache cannot be copied across machines)
 * - AAD binds path + slug (cache file cannot be swapped between apps)
 * - createdAt persisted → clock-rollback detection on load
 * - chmod 600, fail-closed: any anomaly → wipe + revalidate
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { seal, open, hkdf } from '../../core/src/index.js';

const CACHE_VERSION = 1;

function cacheKey(hwid, slug) {
  return hkdf(Buffer.from(hwid, 'utf8'), 'foxforge-cache-v1', `FF1|cache|${slug}`, 32);
}

function aadFor(cachePath, slug) {
  return `FF1|cache|${slug}|${path.basename(cachePath)}`;
}

export function saveCache(cachePath, { payload, hwid, slug }) {
  const key = cacheKey(hwid, slug);
  const blob = seal(key, JSON.stringify({ v: CACHE_VERSION, payload, hwid, slug, createdAt: Date.now() }), aadFor(cachePath, slug));
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(blob), { mode: 0o600 });
  try { fs.chmodSync(cachePath, 0o600); } catch { /* win */ }
}

/**
 * Load + verify offline cache. Returns payload or null (fail-closed).
 * Rollback rule: now >= createdAt AND now <= payload.exp AND hwid matches.
 */
export function loadCache(cachePath, { hwid, slug, now = Date.now() }) {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const stat = fs.statSync(cachePath);
    if (stat.size === 0 || stat.size > 65536) { wipe(cachePath); return null; }
    const blob = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (blob.v !== CACHE_VERSION) { wipe(cachePath); return null; }
    const key = cacheKey(hwid, slug);
    const inner = JSON.parse(open(key, blob, aadFor(cachePath, slug)).toString('utf8'));
    if (inner.v !== CACHE_VERSION || inner.slug !== slug) { wipe(cachePath); return null; }
    if (inner.hwid !== hwid) { wipe(cachePath); return null; }
    // clock rollback / expiry
    if (typeof inner.createdAt !== 'number' || now < inner.createdAt) { wipe(cachePath); return null; }
    if (!inner.payload || typeof inner.payload.exp !== 'number' || now > inner.payload.exp) { wipe(cachePath); return null; }
    return inner.payload;
  } catch {
    wipe(cachePath);
    return null;
  }
}

export function wipe(cachePath) {
  try {
    if (fs.existsSync(cachePath)) {
      // overwrite before unlink (best effort — SSD caveat documented in SECURITY.md)
      const size = fs.statSync(cachePath).size;
      fs.writeFileSync(cachePath, crypto.randomBytes(Math.max(16, Math.min(size, 4096))));
      fs.unlinkSync(cachePath);
    }
  } catch { /* best effort */ }
}
