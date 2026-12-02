/**
 * FoxForge federation sync client (MODE=node) — pulls license batches from
 * the central server into the local DB. Batch-first: loop while has_more,
 * but on 429 STOP immediately and surface Retry-After (never hammer central).
 */
import { fedSign } from '../routes/federation.js';

export function createFedSync({ config, db, audit }) {
  const { centralUrl, nodeId, secret, slug } = config.fed;
  const q = {
    getState: db.prepare('SELECT cursor FROM fed_state WHERE slug = ?'),
    setState: db.prepare(
      'INSERT INTO fed_state (slug, cursor, updated_at) VALUES (?,?,?) ' +
      'ON CONFLICT(slug) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at'
    ),
    appBySlug: db.prepare('SELECT id FROM apps WHERE slug = ?'),
    insertApp: db.prepare(
      'INSERT INTO apps (slug, name, status, key_prefix, key_check_salt, hwid_salt, sign_priv, sign_pub, created_at, default_devices) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?)'
    ),
    updateAppKeys: db.prepare(
      'UPDATE apps SET key_check_salt=?, hwid_salt=?, sign_priv=?, sign_pub=?, status=? WHERE id=?'
    ),
    upsertLicense: db.prepare(
      'INSERT INTO licenses (app_id, key, expiry_type, expires_at, max_devices, hwids, status, note, created_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?) ' +
      'ON CONFLICT(app_id, key) DO UPDATE SET expiry_type=excluded.expiry_type, expires_at=excluded.expires_at, ' +
      'max_devices=excluded.max_devices, hwids=excluded.hwids, status=excluded.status, note=excluded.note'
    ),
    licByAppKey: db.prepare('SELECT hwids FROM licenses WHERE app_id = ? AND key = ?'),
  };

  /**
   * Device bindings accumulate WHERE validations happen (the node) — central
   * usually has '[]'. Never overwrite: union both sides; a corrupt side must
   * not destroy the other (BUG-016).
   */
  function mergeHwids(localStr, centralStr) {
    const parse = (s) => {
      try { const v = JSON.parse(s); return Array.isArray(v) ? v : null; } catch { return null; }
    };
    const local = parse(localStr);
    const central = parse(centralStr);
    if (!local) return central ? JSON.stringify(central) : '[]';
    if (!central) return JSON.stringify(local);
    return JSON.stringify([...new Set([...local, ...central])]);
  }

  function configured() {
    return Boolean(centralUrl && nodeId && secret && slug);
  }

  async function pullOnce(cursor) {
    const body = JSON.stringify({ slug, cursor, limit: 100 });
    const ts = String(Date.now());
    const sig = fedSign(secret, 'POST', '/api/federation/pull', ts, body);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(`${centralUrl}/api/federation/pull`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ff-node': nodeId,
          'x-ff-ts': ts,
          'x-ff-sig': sig,
        },
        body,
        signal: ctrl.signal,
      });
      return res;
    } finally {
      clearTimeout(t);
    }
  }

  function upsertFromBatch(data) {
    const a = data.app;
    if (!a) return 0;
    let appId = q.appBySlug.get(a.slug)?.id;
    const saltBuf = (hex) => Buffer.from(hex, 'hex');
    if (!appId) {
      const ins = q.insertApp.run(
        a.slug, a.name || a.slug, a.status || 'active', a.key_prefix || 'APP',
        saltBuf(a.key_check_salt), saltBuf(a.hwid_salt),
        a.sign_priv, a.sign_pub, a.created_at || Date.now(), a.default_devices || 1
      );
      appId = Number(ins.lastInsertRowid);
    } else {
      q.updateAppKeys.run(saltBuf(a.key_check_salt), saltBuf(a.hwid_salt), a.sign_priv, a.sign_pub, a.status || 'active', appId);
    }
    for (const lic of data.items || []) {
      const centralHwids = lic.hwids || '[]';
      const existing = q.licByAppKey.get(appId, lic.key);
      const hwids = existing ? mergeHwids(existing.hwids, centralHwids) : centralHwids;
      q.upsertLicense.run(
        appId, lic.key, lic.expiry_type, lic.expires_at, lic.max_devices,
        hwids, lic.status || 'active', lic.note || '', lic.created_at || Date.now()
      );
    }
    return (data.items || []).length;
  }

  /**
   * Pull all pending batches. Returns {ok, synced, cursor, throttled?, retryAfterSec?}.
   * On 429: returns immediately with throttled=true — caller must wait Retry-After.
   */
  async function syncOnce() {
    if (!configured()) return { ok: false, reason: 'NOT_CONFIGURED', synced: 0 };
    let cursor = q.getState.get(slug)?.cursor || 0;
    const start = cursor;
    let synced = 0;
    let batches = 0;
    for (;;) {
      let res;
      try {
        res = await pullOnce(cursor);
      } catch {
        return { ok: false, reason: 'NETWORK', synced, cursor };
      }
      if (res.status === 429) {
        const ra = Number(res.headers.get('retry-after')) || 5;
        return { ok: true, synced, cursor, throttled: true, retryAfterSec: ra };
      }
      if (!res.ok) return { ok: false, reason: `HTTP_${res.status}`, synced, cursor };
      const data = await res.json();
      synced += upsertFromBatch(data);
      // malformed central (missing next_cursor) must not poison state (BUG-017)
      cursor = data.next_cursor ?? cursor;
      q.setState.run(slug, cursor, Date.now());
      batches++;
      if (!data.has_more || batches >= 1000) break;
    }
    if (synced > 0) audit?.record?.('node', 'fed.sync', slug, { synced, from: start, to: cursor });
    return { ok: true, synced, cursor, batches };
  }

  let timer = null;
  function start(intervalMs) {
    if (timer || !intervalMs) return;
    timer = setInterval(() => { syncOnce().catch(() => {}); }, intervalMs);
    timer.unref?.();
  }
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { syncOnce, start, stop, configured };
}
