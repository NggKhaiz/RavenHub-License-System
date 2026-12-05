/**
 * FoxForge federation (central side) — self-hosted nodes pull licenses in
 * BATCHES so the central server is never overloaded ("sync theo lô").
 *
 * Auth for pulls: HMAC-SHA256 over FF1|fed|POST|path|ts|sha256(body)
 *   headers: x-ff-node, x-ff-ts, x-ff-sig  (±300s window → replay-resistant)
 * Rate: dedicated per-node budget → 429 + Retry-After (fail loud, never queue unbounded).
 * Admin (JWT): create/list/revoke nodes — secret shown ONCE at creation;
 *   DELETE /nodes/:id revokes immediately (pull with old secret → 401).
 */
import crypto from 'node:crypto';
import express from 'express';
import { requireJWT } from '../middleware/index.js';
import { ipOf } from '../services/ratelimit.js';

const TS_SKEW_MS = 300_000;

export function fedMaterial(method, path, ts, bodyStr) {
  const bodyHash = crypto.createHash('sha256').update(bodyStr || '').digest('hex');
  return `FF1|fed|${method}|${path}|${ts}|${bodyHash}`;
}

export function fedSign(secret, method, path, ts, bodyStr) {
  return crypto.createHmac('sha256', secret).update(fedMaterial(method, path, ts, bodyStr)).digest('hex');
}

function timingEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function federationRoutes({ config, db, license, audit, rateFed }) {
  const r = express.Router();
  const q = {
    insertNode: db.prepare('INSERT INTO fed_nodes (id, app_id, name, secret, created_at) VALUES (?,?,?,?,?)'),
    deleteNode: db.prepare('DELETE FROM fed_nodes WHERE id = ?'),
    nodeById: db.prepare('SELECT * FROM fed_nodes WHERE id = ?'),
    nodesByApp: db.prepare('SELECT id, name, created_at, last_seen_at FROM fed_nodes WHERE app_id = ?'),
    allNodes: db.prepare('SELECT n.id, n.name, n.created_at, n.last_seen_at, a.slug FROM fed_nodes n JOIN apps a ON a.id = n.app_id'),
    touch: db.prepare('UPDATE fed_nodes SET last_seen_at = ? WHERE id = ?'),
    licensesAfter: db.prepare('SELECT id, key, expiry_type, expires_at, max_devices, hwids, status, note, created_at FROM licenses WHERE app_id = ? AND id > ? ORDER BY id ASC LIMIT ?'),
  };

  // ── admin: create node (JWT) ─────────────────────────────────
  r.post('/nodes', requireJWT(config), express.json({ limit: '8kb' }), (req, res, next) => {
    try {
      const { slug, name } = req.body || {};
      const app = license.getApp(slug);
      if (!app) { res.status(404).json({ error: 'NOT_FOUND' }); return; }
      const id = 'fed_' + crypto.randomBytes(6).toString('hex');
      const secret = crypto.randomBytes(32).toString('hex');
      db.tx(() => {
        q.insertNode.run(id, app.id, String(name || '').slice(0, 64), secret, Date.now());
        audit.record('admin', 'fed.create', slug, { id });
      });
      res.status(201).json({ id, secret, slug }); // secret shown once
    } catch (e) { next(e); }
  });

  r.get('/nodes', requireJWT(config), (req, res, next) => {
    try { res.json({ nodes: q.allNodes.all() }); } catch (e) { next(e); }
  });

  // ── admin: revoke node (JWT) — secret dies immediately ─────────
  r.delete('/nodes/:id', requireJWT(config), (req, res, next) => {
    try {
      const node = q.nodeById.get(String(req.params.id || ''));
      if (!node) { res.status(404).json({ error: 'NOT_FOUND' }); return; }
      db.tx(() => {
        q.deleteNode.run(node.id);
        audit.record('admin', 'fed.revoke', node.id, { app_id: node.app_id });
      });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── node: batch pull (HMAC) ──────────────────────────────────
  r.post('/pull', express.json({ limit: '32kb' }), (req, res) => {
    const nodeId = req.headers['x-ff-node'];
    const ts = req.headers['x-ff-ts'];
    const sig = req.headers['x-ff-sig'];
    const node = typeof nodeId === 'string' ? q.nodeById.get(nodeId) : null;
    const authFail = () => res.status(401).json({ error: 'FED_AUTH' });
    if (!node || typeof ts !== 'string' || typeof sig !== 'string') return authFail();
    const tsN = Number(ts);
    if (!Number.isFinite(tsN) || Math.abs(Date.now() - tsN) > TS_SKEW_MS) return authFail();
    const bodyStr = JSON.stringify(req.body || {});
    const expect = fedSign(node.secret, 'POST', '/api/federation/pull', ts, bodyStr);
    if (!timingEqualHex(expect, sig.toLowerCase())) return authFail();

    let app;
    try {
      app = db.prepare('SELECT * FROM apps WHERE id = ?').get(node.app_id);
    } catch { return res.status(500).json({ error: 'INTERNAL' }); }
    if (!app) { res.status(404).json({ error: 'NOT_FOUND' }); return; }
    const { slug, cursor = 0, limit = 50 } = req.body || {};
    if (slug && slug !== app.slug) { res.status(400).json({ error: 'SLUG_MISMATCH' }); return; } // invalid → no budget consumed

    // rate budget AFTER auth+validation — only well-formed pulls consume it
    const chk = rateFed.check(`fed:${node.id}`);
    if (!chk.ok) {
      res.setHeader('Retry-After', String(chk.retryAfterSec));
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }

    try {
      const n = Math.min(Math.max(1, Number(limit) | 0), 100); // hard batch cap
      const c = Math.max(0, Number(cursor) | 0);
      const items = q.licensesAfter.all(app.id, c, n);
      const nextCursor = items.length ? items[items.length - 1].id : c;
      q.touch.run(Date.now(), node.id);
      res.json({
        items,
        next_cursor: nextCursor,
        has_more: items.length === n,
        batch_limit: n,
        app: {
          slug: app.slug,
          name: app.name,
          status: app.status,
          key_prefix: app.key_prefix,
          key_check_salt: Buffer.from(app.key_check_salt).toString('hex'),
          hwid_salt: Buffer.from(app.hwid_salt).toString('hex'),
          sign_priv: app.sign_priv,
          sign_pub: app.sign_pub,
          default_devices: app.default_devices,
        },
      });
    } catch (e) {
      res.status(500).json({ error: 'INTERNAL' });
    }
  });

  return r;
}
