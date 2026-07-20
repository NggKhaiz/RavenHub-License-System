// server.cjs — ravenhubz License Server v2
// Tối ưu cho Render / Railway / bất kỳ free Node.js hosting nào + Turso DB
'use strict';
require('dotenv').config();
const express = require('express');
const path    = require('path');
const fs      = require('fs');
const crypto  = require('crypto');
const https   = require('https');
const http    = require('http');
const FormData = require('form-data');
const db      = require('./db.cjs');
const { signPayload, getPublicKeyPem, ensureKeys } = require('./crypto-keys.cjs');

const PORT              = process.env.PORT || 4170;
const OFFLINE_GRACE_H   = parseInt(process.env.OFFLINE_GRACE_HOURS || '72', 10);
const SELF_RESET_LIMIT  = parseInt(process.env.SELF_RESET_LIMIT    || '2',  10);
const CLEANUP_INTERVAL  = parseInt(process.env.CLEANUP_INTERVAL_MS || String(6 * 3600000), 10); // 6h default
const SELF_PING_URL      = process.env.SELF_PING_URL || ''; // vd: https://myapp.onrender.com/api/v1/health
const SELF_PING_INTERVAL = parseInt(process.env.SELF_PING_INTERVAL_MS || String(5 * 60000), 10); // 5 phút mặc định

// ── Admin secret + Web Auth System ──────────────────────────────────
const bcrypt = require('bcryptjs');

// Generate default credentials hash on first run
const DEFAULT_USERNAME = 'admin';
const DEFAULT_PASSWORD_HASH = bcrypt.hashSync('admin123', 10); // Will be forced to change

// Session storage (in production, use Redis or database)
const sessions = new Map();
const SESSION_DURATION = 15 * 60 * 1000; // 15 minutes

function generateSessionId() {
  return crypto.randomBytes(32).toString('hex');
}

function createSession(username) {
  const sessionId = generateSessionId();
  sessions.set(sessionId, { username, createdAt: Date.now() });
  return sessionId;
}

function validateSession(sessionId) {
  if (!sessionId) return null;
  const session = sessions.get(sessionId);
  if (!session || Date.now() - session.createdAt > SESSION_DURATION) {
    sessions.delete(sessionId);
    return null;
  }
  // Extend session
  session.createdAt = Date.now();
  return session;
}

function destroySession(sessionId) {
  sessions.delete(sessionId);
}

// Admin credentials storage (database-based for persistence across deployments)
// On Render, when DB is fresh or reset, this will auto-create default admin account
const ADMIN_CREDS_FILE = path.join(__dirname, 'admin-creds.local');

async function loadAdminCredsFromDb() {
  try {
    const db = require('./db.cjs');
    // Check if admin_users table exists, create if not
    try {
      await db.getDb().execute(`
        CREATE TABLE IF NOT EXISTS admin_users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          must_change_password INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER
        )
      `);
    } catch (e) {
      console.error('Error creating admin_users table:', e.message);
    }
    
    // Try to get existing admin user
    const res = await db.getDb().execute('SELECT * FROM admin_users WHERE id = 1 LIMIT 1');
    if (res.rows && res.rows.length > 0) {
      const row = res.rows[0];
      return {
        username: row.username,
        passwordHash: row.password_hash,
        mustChange: row.must_change_password === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }
    
    // No admin user exists - this is first run or DB was reset
    // Create default admin account with must_change_password = true
    const now = Date.now();
    const defaultCreds = {
      username: DEFAULT_USERNAME,
      passwordHash: DEFAULT_PASSWORD_HASH,
      mustChange: true,
      createdAt: now,
      updatedAt: null
    };
    
    await db.getDb().execute({
      sql: 'INSERT INTO admin_users (username, password_hash, must_change_password, created_at) VALUES (?, ?, 1, ?)',
      args: [DEFAULT_USERNAME, DEFAULT_PASSWORD_HASH, now]
    });
    
    console.warn('\n⚠️  Đây là lần đầu tiên chạy hoặc DB đã được reset — đã tạo tài khoản admin mặc định:');
    console.warn('   Username: admin');
    console.warn('   Password: admin123');
    console.warn('   ⚠️  Bạn SẼ được yêu cầu đổi mật khẩu ngay khi đăng nhập!\n');
    
    return defaultCreds;
  } catch (e) {
    console.error('Error loading admin credentials from DB:', e.message);
    // Fallback to file-based storage if DB fails
    return loadAdminCredsFromFile();
  }
}

function loadAdminCredsFromFile() {
  // Legacy file-based fallback (for local dev without DB init)
  if (process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD_HASH) {
    return {
      username: process.env.ADMIN_USERNAME,
      passwordHash: process.env.ADMIN_PASSWORD_HASH,
      mustChange: false
    };
  }
  if (fs.existsSync(ADMIN_CREDS_FILE)) {
    return JSON.parse(fs.readFileSync(ADMIN_CREDS_FILE, 'utf8'));
  }
  // First run - create default creds file
  const creds = { username: DEFAULT_USERNAME, passwordHash: DEFAULT_PASSWORD_HASH, mustChange: true };
  fs.writeFileSync(ADMIN_CREDS_FILE, JSON.stringify(creds), { mode: 0o600 });
  console.warn('\n⚠️  Admin credentials chưa được set — đã tạo tài khoản mặc định (file-based):');
  console.warn('   Username: admin');
  console.warn('   Password: admin123');
  console.warn('   ⚠️  Bạn sẽ được yêu cầu đổi mật khẩu khi đăng nhập lần đầu!\n');
  return creds;
}

async function saveAdminCredsToDb(creds) {
  try {
    const db = require('./db.cjs');
    const now = Date.now();
    await db.getDb().execute({
      sql: 'UPDATE admin_users SET username = ?, password_hash = ?, must_change_password = ?, updated_at = ? WHERE id = 1',
      args: [creds.username, creds.passwordHash, creds.mustChange ? 1 : 0, now]
    });
    return true;
  } catch (e) {
    console.error('Error saving admin credentials to DB:', e.message);
    return false;
  }
}

function saveAdminCredsToFile(creds) {
  fs.writeFileSync(ADMIN_CREDS_FILE, JSON.stringify(creds), { mode: 0o600 });
}

async function saveAdminCreds(creds) {
  // Try DB first, fallback to file
  const savedToDb = await saveAdminCredsToDb(creds);
  if (!savedToDb) {
    saveAdminCredsToFile(creds);
  }
}

let adminCreds = null;

// Legacy ADMIN_SECRET support (fallback for backward compatibility)
const ADMIN_SECRET = (() => {
  if (process.env.ADMIN_SECRET) return process.env.ADMIN_SECRET;
  const f = path.join(__dirname, 'admin-secret.local');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  // Don't auto-create anymore - use new auth system
  return null;
})();

// ── Auth middleware + brute-force lockout ─────────────────────────
const ADMIN_FAIL_LIMIT = 10;          // số lần sai tối đa trong window trước khi khoá
const ADMIN_FAIL_WINDOW_MS = 600000;  // 10 phút
const ADMIN_LOCKOUT_MS = 900000;      // khoá 15 phút
const adminFailures = new Map(); // ip -> { count, windowStart, lockUntil }

// New session-based auth middleware
function requireAuth(req, res, next) {
  const sessionId = req.get('x-session-id');
  const session = validateSession(sessionId);
  
  if (!session) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  
  // Check if password change is required
  if (adminCreds.mustChange === true && !req.path.startsWith('/auth/change-password')) {
    return res.status(403).json({ error: 'password_change_required' });
  }
  
  next();
}

// Legacy ADMIN_SECRET middleware (for backward compatibility)
function requireAdmin(req, res, next) {
  // If ADMIN_SECRET is not set, fall back to session-based auth
  if (!ADMIN_SECRET) {
    return requireAuth(req, res, next);
  }
  
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const f = adminFailures.get(ip);

  if (f && f.lockUntil && now < f.lockUntil) {
    return res.status(429).json({ error: 'locked_out', retryAfterMs: f.lockUntil - now });
  }

  const got = req.get('x-admin-secret') || '';
  const ok = ADMIN_SECRET && got.length === ADMIN_SECRET.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(ADMIN_SECRET));

  if (!ok) {
    const rec = (f && now - f.windowStart < ADMIN_FAIL_WINDOW_MS) ? f : { count: 0, windowStart: now, lockUntil: 0 };
    rec.count += 1;
    if (rec.count >= ADMIN_FAIL_LIMIT) rec.lockUntil = now + ADMIN_LOCKOUT_MS;
    adminFailures.set(ip, rec);
    return res.status(401).json({ error: 'unauthorized' });
  }
  adminFailures.delete(ip); // thành công -> xoá lịch sử sai
  next();
}

// ── Security headers ───────────────────────────────────────────────
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.secure || req.get('x-forwarded-proto') === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

// ── HTTPS redirect (production only — không phá local dev http://localhost) ──
function httpsRedirect(req, res, next) {
  const isLocal = req.hostname === 'localhost' || req.hostname === '127.0.0.1';
  if (!isLocal && req.get('x-forwarded-proto') === 'http') {
    return res.redirect(301, `https://${req.get('host')}${req.originalUrl}`);
  }
  next();
}

// ── Rate limiter ─────────────────────────────────────────────────
const buckets = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const ip  = req.ip || 'unknown';
    const now = Date.now();
    let b = buckets.get(ip);
    if (!b || now - b.start > windowMs) { b = { start: now, count: 0 }; buckets.set(ip, b); }
    if (++b.count > max) return res.status(429).json({ error: 'rate_limited' });
    next();
  };
}
setInterval(() => { const t = Date.now(); buckets.forEach((v, k) => { if (t - v.start > 300000) buckets.delete(k); }); }, 300000);

// ── Token ────────────────────────────────────────────────────────
function issueToken(toolId, hwid) {
  const now = Date.now();
  return signPayload({ toolId, hwid, iat: now, exp: now + OFFLINE_GRACE_H * 3600000 });
}

// ── Helpers ──────────────────────────────────────────────────────
async function resolveKeyOrFail(rawKey, res) {
  const row = await db.findKeyByRaw(rawKey);
  if (!row) { res.status(404).json({ valid: false, reason: 'key_not_found' }); return null; }
  return row;
}

const app = express();
app.set('trust proxy', 1);
app.use(httpsRedirect);
app.use(securityHeaders);
app.use(express.json({ limit: '16kb' }));

// ═══════════════════════════════ HEALTH ═══════════════════════════
app.get('/api/v1/health', (_req, res) => res.json({ ok: true, ts: Date.now() }));
app.get('/api/v1/public-key', (_req, res) => res.type('text/plain').send(getPublicKeyPem()));

// ═══════════════════════════════ AUTH API ═════════════════════════

// Check if first-time setup is needed
app.get('/auth/first-run', (_req, res) => {
  res.json({ firstRun: adminCreds.mustChange === true });
});

// Login endpoint
app.post('/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'username and password required' });
    }

    // Check brute force
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const f = adminFailures.get(ip);
    if (f && f.lockUntil && now < f.lockUntil) {
      return res.status(429).json({ error: 'locked_out', retryAfterMs: f.lockUntil - now });
    }

    // Verify credentials
    const validUser = username === adminCreds.username;
    const validPass = validUser && await bcrypt.compare(password, adminCreds.passwordHash);

    if (!validUser || !validPass) {
      // Record failure
      const rec = (f && now - f.windowStart < ADMIN_FAIL_WINDOW_MS) ? f : { count: 0, windowStart: now, lockUntil: 0 };
      rec.count += 1;
      if (rec.count >= ADMIN_FAIL_LIMIT) rec.lockUntil = now + ADMIN_LOCKOUT_MS;
      adminFailures.set(ip, rec);
      return res.status(401).json({ error: 'invalid_credentials' });
    }

    // Success - clear failures and create session
    adminFailures.delete(ip);
    const sessionId = createSession(username);
    
    res.json({ 
      ok: true, 
      sessionId,
      mustChangePassword: adminCreds.mustChange === true
    });
  } catch (e) {
    console.error('/auth/login error:', e);
    res.status(500).json({ error: 'server_error' });
  }
});

// Change password endpoint (requires session)
app.post('/auth/change-password', async (req, res) => {
  try {
    const sessionId = req.get('x-session-id');
    const session = validateSession(sessionId);
    if (!session) {
      return res.status(401).json({ error: 'unauthorized' });
    }

    const { currentPassword, newPassword, newUsername } = req.body || {};
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'new_password_too_short' });
    }

    // Verify current password
    if (!bcrypt.compareSync(currentPassword, adminCreds.passwordHash)) {
      return res.status(401).json({ error: 'current_password_invalid' });
    }

    // Update credentials
    const newCreds = {
      username: newUsername || adminCreds.username,
      passwordHash: bcrypt.hashSync(newPassword, 10),
      mustChange: false
    };
    
    // Save to database (or file fallback)
    await saveAdminCreds(newCreds);
    adminCreds = newCreds;

    res.json({ ok: true });
  } catch (e) {
    console.error('/auth/change-password error:', e);
    res.status(500).json({ error: 'server_error' });
  }
});

// Logout endpoint
app.post('/auth/logout', (req, res) => {
  const sessionId = req.get('x-session-id');
  if (sessionId) destroySession(sessionId);
  res.json({ ok: true });
});

// Session validation endpoint
app.get('/auth/validate', (req, res) => {
  const sessionId = req.get('x-session-id');
  const session = validateSession(sessionId);
  if (!session) {
    return res.status(401).json({ valid: false });
  }
  res.json({ valid: true, username: session.username, mustChangePassword: adminCreds.mustChange === true });
});

// ═══════════════════════════════ CLIENT API ═══════════════════════

app.post('/api/v1/activate', rateLimit(20, 60000), async (req, res) => {
  try {
    const { licenseKey, hwid, toolId } = req.body || {};
    if (!licenseKey || !hwid || !toolId) return res.status(400).json({ valid: false, reason: 'missing_fields' });

    const row = await resolveKeyOrFail(licenseKey, res);
    if (!row) return;
    if (row.tool_id !== toolId) return res.status(403).json({ valid: false, reason: 'wrong_tool' });
    if (row.status !== 'active') return res.status(403).json({ valid: false, reason: 'revoked' });
    if (row.expires_at && Date.now() > Number(row.expires_at)) return res.status(403).json({ valid: false, reason: 'expired' });

    const acts = await db.getActivations(row.id);
    const alreadyBound = acts.some(a => a.hwid === hwid);
    if (!alreadyBound && acts.length >= Number(row.max_activations)) {
      return res.status(403).json({ valid: false, reason: 'max_activations_reached', maxActivations: row.max_activations });
    }
    await db.recordActivation(row.id, hwid);
    res.json({ valid: true, token: issueToken(toolId, hwid), offlineGraceHours: OFFLINE_GRACE_H });
  } catch (e) { console.error('/activate error:', e); res.status(500).json({ valid: false, reason: 'server_error' }); }
});

app.post('/api/v1/validate', rateLimit(60, 60000), async (req, res) => {
  try {
    const { licenseKey, hwid, toolId } = req.body || {};
    if (!licenseKey || !hwid || !toolId) return res.status(400).json({ valid: false, reason: 'missing_fields' });

    const row = await resolveKeyOrFail(licenseKey, res);
    if (!row) return;
    if (row.tool_id !== toolId) return res.status(403).json({ valid: false, reason: 'wrong_tool' });
    if (row.status !== 'active') return res.status(403).json({ valid: false, reason: 'revoked' });
    if (row.expires_at && Date.now() > Number(row.expires_at)) return res.status(403).json({ valid: false, reason: 'expired' });

    const acts = await db.getActivations(row.id);
    if (!acts.some(a => a.hwid === hwid)) return res.status(403).json({ valid: false, reason: 'hwid_not_authorized' });

    await db.recordActivation(row.id, hwid);
    res.json({ valid: true, token: issueToken(toolId, hwid), offlineGraceHours: OFFLINE_GRACE_H });
  } catch (e) { console.error('/validate error:', e); res.status(500).json({ valid: false, reason: 'server_error' }); }
});

app.post('/api/v1/reset-hwid', rateLimit(10, 60000), async (req, res) => {
  try {
    const { licenseKey, oldHwid, newHwid, toolId } = req.body || {};
    if (!licenseKey || !oldHwid || !newHwid || !toolId) return res.status(400).json({ ok: false, reason: 'missing_fields' });

    const row = await db.findKeyByRaw(licenseKey);
    if (!row || row.tool_id !== toolId || row.status !== 'active') return res.status(403).json({ ok: false, reason: 'invalid_key' });

    const acts = await db.getActivations(row.id);
    if (!acts.some(a => a.hwid === oldHwid)) return res.status(403).json({ ok: false, reason: 'old_hwid_not_bound' });

    const now = Date.now();
    const resetInWindow = Number(row.reset_count) || 0;
    const windowStart = Number(row.reset_window_start) || 0;
    if (resetInWindow >= SELF_RESET_LIMIT && now - windowStart < 30 * 86400000) {
      return res.status(429).json({ ok: false, reason: 'reset_limit_reached', limit: SELF_RESET_LIMIT });
    }
    await db.removeActivation(row.id, oldHwid);
    await db.recordActivation(row.id, newHwid);
    await db.incrementResetCount(row.id);
    res.json({ ok: true });
  } catch (e) { console.error('/reset-hwid error:', e); res.status(500).json({ ok: false, reason: 'server_error' }); }
});

// ═══════════════════════════════ ADMIN API ════════════════════════

app.post('/admin/keys', requireAdmin, async (req, res) => {
  try {
    const { customerName, toolId, maxActivations, expiresInDays } = req.body || {};
    if (!toolId) return res.status(400).json({ error: 'toolId required' });
    const result = await db.createKey({ customerName, toolId, maxActivations: maxActivations || 1, expiresInDays: expiresInDays || null });
    await db.logAudit('create', result.keyPreview, `tool=${toolId} customer=${customerName||''}`, req.ip);
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/keys', requireAdmin, async (req, res) => {
  try {
    const keys = await db.listKeys();
    // Gắn thêm số activations cho mỗi key
    const withActs = await Promise.all(keys.map(async k => ({
      ...k, activationCount: (await db.getActivations(k.id)).length,
    })));
    res.json(withActs);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/keys/trash', requireAdmin, async (req, res) => {
  try { res.json(await db.listTrash()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/keys/revoke',   requireAdmin, async (req, res) => {
  try {
    const ok = await db.setStatus(req.body?.licenseKey, 'revoked');
    if (ok) await db.logAudit('revoke', (req.body?.licenseKey || '').slice(-4), null, req.ip);
    res.json({ ok });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/keys/unrevoke', requireAdmin, async (req, res) => {
  try {
    const ok = await db.setStatus(req.body?.licenseKey, 'active');
    if (ok) await db.logAudit('unrevoke', (req.body?.licenseKey || '').slice(-4), null, req.ip);
    res.json({ ok });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/keys/reset-hwid', requireAdmin, async (req, res) => {
  try {
    const { licenseKey, hwid } = req.body || {};
    const row = await db.findKeyByRaw(licenseKey);
    if (!row) return res.status(404).json({ ok: false, reason: 'key_not_found' });
    const ok = await db.removeActivation(row.id, hwid);
    if (ok) await db.logAudit('reset-hwid', row.key_preview, hwid, req.ip);
    res.json({ ok });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/keys/:key/activations', requireAdmin, async (req, res) => {
  try {
    const row = await db.findKeyByRaw(req.params.key);
    if (!row) return res.status(404).json({ error: 'key_not_found' });
    res.json(await db.getActivations(row.id));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/keys/notes', requireAdmin, async (req, res) => {
  try {
    const { licenseKey, notes } = req.body || {};
    res.json({ ok: await db.updateNotes(licenseKey, notes || '') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Hành động hàng loạt theo id (dùng cho dashboard "chọn nhiều"). Đã có ADMIN_SECRET gate
// nên không cần nhập lại full key cho từng item — riêng delete-forever vẫn nên cẩn trọng
// nên dashboard sẽ hỏi xác nhận rõ ràng trước khi gọi.
const BULK_ACTIONS = {
  revoke:         (ids) => db.bulkSetStatusByIds(ids, 'revoked'),
  unrevoke:       (ids) => db.bulkSetStatusByIds(ids, 'active'),
  trash:          (ids) => db.bulkTrashByIds(ids),
  restore:        (ids) => db.bulkRestoreByIds(ids),
  'delete-forever': (ids) => db.bulkDeleteForeverByIds(ids),
};
app.post('/admin/keys/bulk', requireAdmin, async (req, res) => {
  try {
    const { ids, action } = req.body || {};
    if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ ok: false, reason: 'ids required' });
    const fn = BULK_ACTIONS[action];
    if (!fn) return res.status(400).json({ ok: false, reason: 'action không hợp lệ' });
    if (action === 'delete-forever' && req.body?.confirm !== 'DELETE') {
      return res.status(400).json({ ok: false, reason: 'confirm phải đúng bằng "DELETE"' });
    }
    const affected = await fn(ids.map(Number).filter(Number.isFinite));
    await db.logAudit(`bulk:${action}`, null, `ids=${ids.join(',')} affected=${affected}`, req.ip);
    res.json({ ok: true, affected });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/audit-log', requireAdmin, async (req, res) => {
  try { res.json(await db.getAuditLog(parseInt(req.query.limit, 10) || 100)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// XOÁ TOÀN BỘ DATABASE — yêu cầu gõ đúng chuỗi xác nhận, không thể hoàn tác.
app.post('/admin/clean-all', requireAdmin, async (req, res) => {
  try {
    if (req.body?.confirm !== 'DELETE_EVERYTHING') {
      return res.status(400).json({ ok: false, reason: 'confirm phải đúng bằng "DELETE_EVERYTHING"' });
    }
    await db.cleanAll();
    await db.logAudit('clean-all', null, 'TOÀN BỘ DATABASE ĐÃ BỊ XOÁ', req.ip);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/stats', requireAdmin, async (req, res) => {
  try { res.json(await db.getStats()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/cleanup', requireAdmin, async (req, res) => {
  try { res.json({ deleted: await db.cleanupExpiredActivations() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════ BUILD TOOL API ════════════════════
// Upload file lên Catbox.moe và trả về link download
async function uploadToCatbox(fileBuffer, filename) {
  const maxRetries = 3;
  let lastError;
  
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await new Promise(resolve => setTimeout(resolve, attempt * 500)); // Retry với delay tăng dần
      
      const result = await new Promise((resolve, reject) => {
        const form = new FormData();
        form.append('reqtype', 'fileupload');
        form.append('fileToUpload', fileBuffer, {
          filename: filename,
          contentType: 'application/octet-stream'
        });

        const req = https.request('https://catbox.moe/user/api.php', {
          method: 'POST',
          headers: form.getHeaders(),
          timeout: 30000
        }, (res) => {
          let data = '';
          res.on('data', chunk => data += chunk);
          res.on('end', () => {
            if (res.statusCode === 200 && data.trim()) {
              resolve(data.trim());
            } else {
              reject(new Error(`Catbox upload failed: ${res.statusCode} - ${data}`));
            }
          });
        });

        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          reject(new Error('Upload timeout'));
        });
        form.pipe(req);
      });
      
      return result;
    } catch (e) {
      lastError = e;
      console.warn(`⚠️ Catbox upload attempt ${attempt} failed: ${e.message}`);
      if (attempt === maxRetries) break;
    }
  }
  
  throw new Error(`Catbox upload failed after ${maxRetries} attempts: ${lastError?.message}`);
}

// Endpoint nhận source code từ dashboard, inject license, obfuscate, package và upload lên Catbox
app.post('/admin/build', requireAdmin, async (req, res) => {
  try {
    const { sourceCode, toolId, licenseKey, targetOS, obfuscationLevel, bakeKey } = req.body || {};
    
    if (!sourceCode || !toolId) {
      return res.status(400).json({ error: 'sourceCode và toolId là bắt buộc' });
    }

    // Stage 1: Validate source code
    if (!sourceCode.includes('module.exports') && !sourceCode.includes('export')) {
      console.warn('⚠️ Source code có thể không phải module Node.js hợp lệ');
    }

    // Stage 2: Inject license client vào source code
    const licenseClientPath = path.join(__dirname, 'client', 'license-client.cjs');
    const licenseClientCode = fs.readFileSync(licenseClientPath, 'utf8');
    
    let injectedCode = licenseClientCode + '\n\n// === USER SOURCE CODE ===\n' + sourceCode;
    
    if (bakeKey && licenseKey) {
      // Nhúng sẵn license key vào code
      injectedCode = injectedCode.replace(
        /const LICENSE_KEY\s*=\s*null;/,
        `const LICENSE_KEY = '${licenseKey}'; // Baked key`
      );
    }

    // Stage 3: Obfuscate code
    const JavaScriptObfuscator = require('javascript-obfuscator');
    const obfuscationOptions = {
      compact: true,
      controlFlowFlattening: obfuscationLevel === 'maximum' || obfuscationLevel === 'high',
      controlFlowFlatteningThreshold: 0.75,
      deadCodeInjection: obfuscationLevel === 'maximum',
      deadCodeInjectionThreshold: 0.4,
      simplify: true,
      splitStrings: obfuscationLevel !== 'low',
      stringArray: true,
      stringArrayEncoding: ['rc4', 'base64'],
      stringArrayThreshold: 0.75,
      transformObjectKeys: true,
      renameGlobals: false,
      selfDefending: obfuscationLevel === 'maximum' || obfuscationLevel === 'high',
      debugProtection: obfuscationLevel === 'maximum',
      debugProtectionInterval: obfuscationLevel === 'maximum' ? 4000 : 0,
      rotateStringArray: true,
      reservedNames: [],
      reservedStrings: [],
      seed: 0,
      sourceMap: false,
      sourceMapBaseUrl: '',
      sourceMapFileName: '',
      sourceMapMode: 'separate',
      unicodeEscapeSequence: false
    };

    const obfuscatedResult = JavaScriptObfuscator.obfuscate(injectedCode, obfuscationOptions);
    const finalCode = obfuscatedResult.getObfuscatedCode();

    // Stage 4: Tạo file output
    const tmpDir = path.join(__dirname, 'tmp-build-' + Date.now());
    fs.mkdirSync(tmpDir, { recursive: true });
    
    const outputFile = path.join(tmpDir, `ravenhub-tool-${targetOS}-${Date.now()}.cjs`);
    fs.writeFileSync(outputFile, finalCode);

    // Stage 5: Upload lên Catbox
    const fileBuffer = fs.readFileSync(outputFile);
    const filename = `ravenhub-tool-${targetOS}-${Date.now()}.cjs`;
    
    const catboxUrl = await uploadToCatbox(fileBuffer, filename);
    
    // Dọn dẹp thư mục tạm
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {
      console.warn('⚠️ Không thể xóa thư mục tạm:', e.message);
    }

    // Lưu thông tin build vào database
    await db.logAudit('build', toolId, `OS=${targetOS} Level=${obfuscationLevel} Catbox=${catboxUrl}`, req.ip);

    res.json({ 
      success: true, 
      downloadUrl: catboxUrl, 
      filename: filename,
      message: 'Build thành công! File đã được upload lên Catbox.moe'
    });

  } catch (e) {
    console.error('Build error:', e);
    res.status(500).json({ error: 'Build thất bại: ' + e.message });
  }
});

// ═══════════════════════════════ WEB DASHBOARD ════════════════════
const DASHBOARD_HTML = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');

app.get('/admin/dashboard', (req, res) => {
  // Inject admin secret hint vào dashboard (chỉ khi local dev — trên production KHÔNG set SHOW_SECRET)
  const hint = process.env.NODE_ENV !== 'production' && process.env.ADMIN_SECRET ? '' : '';
  res.type('html').send(DASHBOARD_HTML.replace('{{HINT}}', hint));
});

// ═══════════════════════════════ STARTUP ══════════════════════════
async function start() {
  ensureKeys();

  try {
    await db.initDb();
    console.log('✅ Database connected');
    
    // Load admin credentials from database (creates default if first run)
    adminCreds = await loadAdminCredsFromDb();
  } catch (e) {
    console.error('💥 Không kết nối được Turso database.');
    if (String(e.message || '').includes('401') || e.code === 'SERVER_ERROR') {
      console.error('   → HTTP 401: TURSO_TOKEN sai hoặc thiếu. Kiểm tra lại trên Render → Environment:');
      console.error('     1. TURSO_TOKEN có giá trị đầy đủ không (token dạng eyJ...rất dài, không bị cắt)?');
      console.error('     2. Token này được tạo cho ĐÚNG database trong TURSO_URL không?');
      console.error('     3. Token có khoảng trắng/dòng mới thừa do dán nhầm không?');
      console.error('     Fix: chạy lại `turso db tokens create <tên-db>`, dán token mới, không gõ tay.');
    } else {
      console.error('   →', e.message);
    }
    process.exit(1);
  }

  // Auto-cleanup định kỳ
  setInterval(async () => {
    try {
      const n = await db.cleanupExpiredActivations();
      if (n > 0) console.log(`[cleanup] Deleted ${n} expired activations`);
    } catch (e) { console.error('[cleanup] error:', e.message); }
  }, CLEANUP_INTERVAL);

  // Self-ping để tránh sleep trên Render free tier
  // Set SELF_PING_URL=https://your-app.onrender.com/api/v1/health trong env
  if (SELF_PING_URL) {
    const transport = SELF_PING_URL.startsWith('https') ? require('https') : require('http');
    setInterval(() => {
      transport.get(SELF_PING_URL, (r) => r.resume()).on('error', () => {});
    }, SELF_PING_INTERVAL);
    console.log(`✅ Self-ping enabled → ${SELF_PING_URL} (mỗi ${SELF_PING_INTERVAL / 60000} phút)`);
  }

  app.listen(PORT, () => {
    console.log(`\nravenhubz license server v2 → http://localhost:${PORT}`);
    console.log(`Dashboard → http://localhost:${PORT}/admin/dashboard\n`);
  });
}

start().catch(e => { console.error('💥 Startup failed:', e); process.exit(1); });
