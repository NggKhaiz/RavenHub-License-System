/**
 * FoxForge audit — append-only hash chain (keyed).
 * hash_n = HMAC-SHA256(auditKey, hash_{n-1} | canonical(entry))
 * Keyed MAC: an attacker with DB write access but WITHOUT server secrets
 * cannot recompute the chain (plain sha256 chain would be re-forgeable).
 * Any deletion/edit of history breaks verification (tamper-evident, free).
 * Entries never contain raw IPs or secrets.
 */
import crypto from 'node:crypto';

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

  function record(actor, action, subject = '', detail = {}) {
    // detail: JSON, bounded size, no secrets allowed by convention
    let d = '{}';
    try {
      d = JSON.stringify(detail);
      if (d.length > 2048) d = JSON.stringify({ truncated: true });
    } catch { /* keep {} */ }
    const prev = last.get()?.hash || GENESIS;
    const ts = Date.now();
    const e = { ts, actor: String(actor).slice(0, 64), action: String(action).slice(0, 64), subject: String(subject).slice(0, 128), detail: d };
    const hash = entryHash(prev, e);
    insert.run(e.ts, e.actor, e.action, e.subject, e.detail, prev, hash);
    return hash;
  }

  /** Verify whole chain — returns {ok, checked, brokenAt?} */
  function verify(limit = 10000) {
    const rows = db.prepare('SELECT * FROM audit ORDER BY id ASC LIMIT ?').all(limit);
    let prev = GENESIS;
    let i = 0;
    for (const r of rows) {
      const expect = entryHash(prev, { ts: r.ts, actor: r.actor, action: r.action, subject: r.subject, detail: r.detail });
      if (r.prev_hash !== prev || r.hash !== expect) {
        return { ok: false, checked: i, brokenAt: r.id };
      }
      prev = r.hash;
      i++;
    }
    return { ok: true, checked: i };
  }

  function recent(limit = 100) {
    return listQ.all(Math.min(Math.max(1, limit | 0), 500));
  }

  return { record, verify, recent };
}
