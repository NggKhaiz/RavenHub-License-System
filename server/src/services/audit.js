/**
 * FoxForge audit — append-only hash chain (keyed).
 * hash_n = HMAC-SHA256(auditKey, hash_{n-1} | canonical(entry))
 * Keyed MAC: an attacker with DB write access but WITHOUT server secrets
 * cannot recompute the chain (plain sha256 chain would be re-forgeable).
 * Any deletion/edit of history breaks verification (tamper-evident, free).
 * Entries never contain raw IPs or secrets.
 */
import crypto from 'node:crypto';
import { timingEqual } from '../../../packages/core/src/random.js';

const GENESIS = '0'.repeat(64);

export function createAuditService(db, { auditKey } = {}) {
  if (!auditKey || (typeof auditKey !== 'string' && !Buffer.isBuffer(auditKey))) {
    throw new Error('[audit] auditKey required (fail-closed — keyed chain)');
  }
  const key = Buffer.isBuffer(auditKey) ? auditKey : Buffer.from(String(auditKey), 'hex');

  function entryHash(prevHash, e) {
    const material = `${prevHash}|${e.ts}|${e.actor}|${e.action}|${e.subject}|${e.detail}`;
    return crypto.createHmac('sha256', key).update(material).digest('hex');
  }

  const insert = db.prepare(
    'INSERT INTO audit (ts, actor, action, subject, detail, prev_hash, hash) VALUES (?,?,?,?,?,?,?)'
  );
  const last = db.prepare('SELECT hash FROM audit ORDER BY id DESC LIMIT 1');
  const listQ = db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?');

  function insertOne(ts, actor, action, subject, detail) {
    const prev = last.get()?.hash || GENESIS;
    const e = { ts, actor, action, subject, detail };
    const hash = entryHash(prev, e);
    insert.run(e.ts, e.actor, e.action, e.subject, e.detail, prev, hash);
    return hash;
  }

  function canon(actor, action, subject, detail) {
    let d = '{}';
    try {
      d = JSON.stringify(detail);
      if (d.length > 2048) d = JSON.stringify({ truncated: true });
    } catch { /* keep {} */ }
    return {
      ts: Date.now(),
      actor: String(actor).slice(0, 64),
      action: String(action).slice(0, 64),
      subject: String(subject).slice(0, 128),
      detail: d,
    };
  }

  // High-volume client validations are deferred (≤2s): one durable write
  // path for admin/security events, batched WAL traffic for telemetry.
  // Drain order is FIFO and record()/verify()/recent() always drain first,
  // so the chain never reorders. A crash loses ≤2s of *client* validation
  // rows only — admin actions are never queued.
  /** @type {Array<{ts:number,actor:string,action:string,subject:string,detail:string}>} */
  const deferred = [];
  function recordDeferred(actor, action, subject = '', detail = {}) {
    deferred.push(canon(actor, action, subject, detail));
    if (deferred.length >= 250) drainDeferred();
  }
  function drainDeferred() {
    if (!deferred.length) return;
    const batch = deferred.splice(0, deferred.length);
    try {
      for (const e of batch) insertOne(e.ts, e.actor, e.action, e.subject, e.detail);
    } catch (err) {
      // DB closed (shutdown/test teardown): drop telemetry rows only —
      // admin actions never enter this queue, so the security trail is safe.
      if (!/not open|closed/i.test(String(err?.message))) throw err;
    }
  }
  const flusher = setInterval(drainDeferred, 2000);
  flusher.unref?.();

  function record(actor, action, subject = '', detail = {}) {
    drainDeferred(); // keep FIFO order across deferred + immediate
    const c = canon(actor, action, subject, detail);
    return insertOne(c.ts, c.actor, c.action, c.subject, c.detail);
  }

  /**
   * Verify the WHOLE chain — returns {ok, checked, brokenAt?}.
   * (Was limit=10000, which silently verified only the oldest prefix and
   * missed tampering past row 10k — chains exceed that in days (BUG-020).)
   * Pass a finite limit only for explicitly scoped spot-checks.
   */
  function verify(limit = Infinity) {
    drainDeferred();
    const rows = Number.isFinite(limit)
      ? db.prepare('SELECT * FROM audit ORDER BY id ASC LIMIT ?').all(limit)
      : db.prepare('SELECT * FROM audit ORDER BY id ASC').all();
    let prev = GENESIS;
    let i = 0;
    for (const r of rows) {
      const expect = entryHash(prev, { ts: r.ts, actor: r.actor, action: r.action, subject: r.subject, detail: r.detail });
      // constant-time: chain hashes are keyed (secret-derived) — never ===/!==
      if (!timingEqual(r.prev_hash, prev) || !timingEqual(r.hash, expect)) {
        return { ok: false, checked: i, brokenAt: r.id };
      }
      prev = r.hash;
      i++;
    }
    return { ok: true, checked: i };
  }

  function recent(limit = 100) {
    drainDeferred();
    return listQ.all(Math.min(Math.max(1, limit | 0), 500));
  }

  return { record, recordDeferred, verify, recent, drain: drainDeferred };
}
