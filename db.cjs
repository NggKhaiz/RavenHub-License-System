// db.cjs — Async database layer dùng @libsql/client (Turso / local file đều được).
// Env vars:
//   TURSO_URL   = libsql://xxx.turso.io (production) | file:./dev.db (local dev)
//   TURSO_TOKEN = <turso auth token>   (chỉ cần cho libsql://, không cần cho file:)
'use strict';
require('dotenv').config();
const crypto = require('crypto');
const { createClient } = require('@libsql/client');

let _db = null;
function getDb() {
  if (_db) return _db;
  const url = process.env.TURSO_URL;
  const token = process.env.TURSO_TOKEN;
  if (!url) {
    console.error('❌ TURSO_URL chưa được set trong env vars.');
    process.exit(1);
  }
  if (url.startsWith('libsql://') && !token) {
    console.error('❌ TURSO_TOKEN chưa được set (bắt buộc với libsql://, không bắt buộc với file:).');
    console.error('   Chạy: turso db tokens create <tên-db>   để lấy token, rồi điền vào Render → Environment.');
    process.exit(1);
  }
  _db = createClient({ url, authToken: token || '' });
  return _db;
}

// Export getDb for use in server.cjs admin credentials loading
module.exports.getDb = getDb;

async function initDb() {
  const db = getDb();
  await db.executeMultiple(`
    CREATE TABLE IF NOT EXISTS keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_hash TEXT UNIQUE NOT NULL,
      key_preview TEXT NOT NULL,
      customer_name TEXT,
      tool_id TEXT NOT NULL,
      max_activations INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      reset_count INTEGER NOT NULL DEFAULT 0,
      reset_window_start INTEGER,
      notes TEXT
    );
    CREATE TABLE IF NOT EXISTS activations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_id INTEGER NOT NULL REFERENCES keys(id),
      hwid TEXT NOT NULL,
      activated_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      UNIQUE(key_id, hwid)
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      action TEXT NOT NULL,
      target_preview TEXT,
      detail TEXT,
      ip TEXT
    );
  `);
  // Migration: thêm cột notes / deleted_at nếu DB được tạo từ bản cũ chưa có.
  try { await db.execute('ALTER TABLE keys ADD COLUMN notes TEXT'); } catch (e) { /* đã tồn tại, bỏ qua */ }
  try { await db.execute('ALTER TABLE keys ADD COLUMN deleted_at INTEGER'); } catch (e) { /* đã tồn tại, bỏ qua */ }
}

async function logAudit(action, targetPreview, detail, ip) {
  await getDb().execute({
    sql: 'INSERT INTO audit_log (ts, action, target_preview, detail, ip) VALUES (?, ?, ?, ?, ?)',
    args: [Date.now(), action, targetPreview || null, detail || null, ip || null],
  });
}

async function getAuditLog(limit = 100) {
  const res = await getDb().execute({ sql: 'SELECT * FROM audit_log ORDER BY ts DESC LIMIT ?', args: [limit] });
  return res.rows;
}

function hashKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

// Format: RVHZ-XXXX-XXXX-XXXX-XXXX, ký tự rõ ràng (bỏ 0/O, 1/I)
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateRawKey() {
  const groups = [];
  for (let g = 0; g < 4; g++) {
    const bytes = crypto.randomBytes(4);
    groups.push(Array.from({ length: 4 }, (_, i) => ALPHA[bytes[i] % ALPHA.length]).join(''));
  }
  return `RVHZ-${groups.join('-')}`;
}

async function createKey({ customerName, toolId, maxActivations = 1, expiresInDays = null }) {
  const rawKey = generateRawKey();
  const keyHash = hashKey(rawKey);
  const keyPreview = rawKey.slice(-4); // 4 ký tự cuối để nhận diện, không đủ để dùng
  const now = Date.now();
  const expiresAt = expiresInDays ? now + expiresInDays * 86400000 : null;
  await getDb().execute({
    sql: `INSERT INTO keys (key_hash, key_preview, customer_name, tool_id, max_activations, status, created_at, expires_at)
          VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
    args: [keyHash, keyPreview, customerName || null, toolId, maxActivations, now, expiresAt],
  });
  return { rawKey, keyPreview, toolId, maxActivations, expiresAt };
}

async function findKeyByRaw(rawKey) {
  const res = await getDb().execute({ sql: 'SELECT * FROM keys WHERE key_hash = ?', args: [hashKey(rawKey)] });
  return res.rows[0] || null;
}

async function getActivations(keyId) {
  const res = await getDb().execute({ sql: 'SELECT * FROM activations WHERE key_id = ? ORDER BY activated_at ASC', args: [keyId] });
  return res.rows;
}

async function recordActivation(keyId, hwid) {
  const now = Date.now();
  // INSERT OR REPLACE: upsert — cập nhật last_seen_at nếu đã tồn tại
  await getDb().execute({
    sql: `INSERT INTO activations (key_id, hwid, activated_at, last_seen_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(key_id, hwid) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
    args: [keyId, hwid, now, now],
  });
}

async function removeActivation(keyId, hwid) {
  const res = await getDb().execute({ sql: 'DELETE FROM activations WHERE key_id = ? AND hwid = ?', args: [keyId, hwid] });
  return res.rowsAffected > 0;
}

async function setStatus(rawKey, status) {
  const res = await getDb().execute({ sql: 'UPDATE keys SET status = ? WHERE key_hash = ?', args: [status, hashKey(rawKey)] });
  return res.rowsAffected > 0;
}

async function listKeys() {
  const res = await getDb().execute(
    "SELECT id, key_preview, customer_name, tool_id, max_activations, status, created_at, expires_at, notes FROM keys WHERE deleted_at IS NULL ORDER BY created_at DESC"
  );
  return res.rows;
}

async function listTrash() {
  const res = await getDb().execute(
    "SELECT id, key_preview, customer_name, tool_id, max_activations, status, created_at, expires_at, notes, deleted_at FROM keys WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"
  );
  return res.rows;
}

function idPlaceholders(ids) { return ids.map(() => '?').join(','); }

async function bulkSetStatusByIds(ids, status) {
  if (!ids.length) return 0;
  const res = await getDb().execute({
    sql: `UPDATE keys SET status = ? WHERE id IN (${idPlaceholders(ids)})`,
    args: [status, ...ids],
  });
  return res.rowsAffected;
}

async function bulkTrashByIds(ids) {
  if (!ids.length) return 0;
  const res = await getDb().execute({
    sql: `UPDATE keys SET deleted_at = ? WHERE id IN (${idPlaceholders(ids)})`,
    args: [Date.now(), ...ids],
  });
  return res.rowsAffected;
}

async function bulkRestoreByIds(ids) {
  if (!ids.length) return 0;
  const res = await getDb().execute({
    sql: `UPDATE keys SET deleted_at = NULL WHERE id IN (${idPlaceholders(ids)})`,
    args: ids,
  });
  return res.rowsAffected;
}

async function bulkDeleteForeverByIds(ids) {
  if (!ids.length) return 0;
  const ph = idPlaceholders(ids);
  await getDb().execute({ sql: `DELETE FROM activations WHERE key_id IN (${ph})`, args: ids });
  const res = await getDb().execute({ sql: `DELETE FROM keys WHERE id IN (${ph})`, args: ids });
  return res.rowsAffected;
}

async function incrementResetCount(keyId) {
  const ONE_MONTH = 30 * 86400000;
  const res = await getDb().execute({ sql: 'SELECT reset_count, reset_window_start FROM keys WHERE id = ?', args: [keyId] });
  let { reset_count, reset_window_start } = res.rows[0];
  const now = Date.now();
  if (!reset_window_start || now - reset_window_start > ONE_MONTH) {
    reset_count = 0; reset_window_start = now;
  }
  reset_count = (Number(reset_count) || 0) + 1;
  await getDb().execute({ sql: 'UPDATE keys SET reset_count = ?, reset_window_start = ? WHERE id = ?', args: [reset_count, reset_window_start, keyId] });
  return reset_count;
}

// Auto-cleanup: xoá activation của key đã hết hạn / bị revoke (để DB không phình)
async function cleanupExpiredActivations() {
  const now = Date.now();
  const res = await getDb().execute({
    sql: `DELETE FROM activations WHERE key_id IN (
            SELECT id FROM keys WHERE status = 'revoked' OR (expires_at IS NOT NULL AND expires_at < ?)
          )`,
    args: [now],
  });
  return res.rowsAffected;
}

// Stats tổng hợp cho dashboard
async function getStats() {
  const [total, active, revoked, acts, trashed] = await Promise.all([
    getDb().execute("SELECT COUNT(*) as c FROM keys WHERE deleted_at IS NULL"),
    getDb().execute("SELECT COUNT(*) as c FROM keys WHERE status = 'active' AND deleted_at IS NULL"),
    getDb().execute("SELECT COUNT(*) as c FROM keys WHERE status = 'revoked' AND deleted_at IS NULL"),
    getDb().execute('SELECT COUNT(*) as c FROM activations'),
    getDb().execute("SELECT COUNT(*) as c FROM keys WHERE deleted_at IS NOT NULL"),
  ]);
  return {
    totalKeys: Number(total.rows[0].c),
    activeKeys: Number(active.rows[0].c),
    revokedKeys: Number(revoked.rows[0].c),
    totalActivations: Number(acts.rows[0].c),
    trashedKeys: Number(trashed.rows[0].c),
  };
}

async function updateNotes(rawKey, notes) {
  const res = await getDb().execute({ sql: 'UPDATE keys SET notes = ? WHERE key_hash = ?', args: [notes, hashKey(rawKey)] });
  return res.rowsAffected > 0;
}

// XOÁ TOÀN BỘ — keys + activations. Không thể hoàn tác. Dùng cho nút "Clean All" trên dashboard.
async function cleanAll() {
  await getDb().executeMultiple('DELETE FROM activations; DELETE FROM keys;');
}

module.exports = {
  initDb, hashKey, createKey, findKeyByRaw, getActivations,
  recordActivation, removeActivation, setStatus, listKeys, listTrash,
  incrementResetCount, cleanupExpiredActivations, getStats,
  updateNotes, cleanAll, logAudit, getAuditLog,
  bulkSetStatusByIds, bulkTrashByIds, bulkRestoreByIds, bulkDeleteForeverByIds,
};
