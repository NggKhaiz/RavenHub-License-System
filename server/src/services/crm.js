/**
 * FoxForge CRM — customers + deals + key linkage.
 *
 * Security rules (ECC security-review):
 *  - whitelist validation only (status enums, bounded strings, email shape)
 *  - prepared statements everywhere; no string-built SQL
 *  - integer cents for money (never float)
 *  - deleting a customer NEVER deletes license rows: unlink first, cascade
 *    only deals (owned child rows)
 *  - every mutation goes through the keyed audit chain
 */
import { RavenError } from '../../../packages/core/src/errors.js';

const CUSTOMER_STATUS = Object.freeze(['lead', 'active', 'churned']);
const DEAL_STATUS = Object.freeze(['open', 'won', 'lost']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const MAX_MONEY_CENTS = 100_000_000_00; // $100M — sanity bound

function cleanName(v) {
  const s = String(v ?? '').trim();
  if (s.length < 1 || s.length > 120) throw new RavenError('INVALID_ARGUMENT', 'name 1..120');
  return s;
}
function cleanEmail(v) {
  if (v === undefined || v === null || v === '') return '';
  const s = String(v).trim();
  if (s.length > 200 || !EMAIL_RE.test(s)) throw new RavenError('INVALID_ARGUMENT', 'email invalid');
  return s;
}
function cleanCompany(v) {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  if (s.length > 200) throw new RavenError('INVALID_ARGUMENT', 'company too long');
  return s;
}
function cleanNotes(v) {
  if (v === undefined || v === null) return '';
  const s = String(v);
  if (s.length > 2000) throw new RavenError('INVALID_ARGUMENT', 'notes too long');
  return s;
}
function cleanStatus(v, allowed, dflt) {
  if (v === undefined || v === null || v === '') return dflt;
  const s = String(v);
  if (!allowed.includes(s)) throw new RavenError('INVALID_ARGUMENT', 'status not allowed');
  return s;
}
function parseId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new RavenError('INVALID_ARGUMENT', 'id invalid');
  return n;
}
function cleanAmount(v) {
  // strict: JSON numbers only — booleans/strings must not coerce into money
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_MONEY_CENTS) {
    throw new RavenError('INVALID_ARGUMENT', 'amountCents integer 0..max');
  }
  return v;
}
function cleanTitle(v) {
  const s = String(v ?? '').trim();
  if (s.length < 1 || s.length > 160) throw new RavenError('INVALID_ARGUMENT', 'title 1..160');
  return s;
}
function cleanCurrency(v) {
  if (v === undefined || v === null || v === '') return 'USD';
  const s = String(v).toUpperCase();
  if (!CURRENCY_RE.test(s)) throw new RavenError('INVALID_ARGUMENT', 'currency ISO-3');
  return s;
}

/** @param {any} db @param {any} audit */
export function createCrmService(db, audit) {
  const q = {
    insertCustomer: db.prepare(
      'INSERT INTO customers (name, email, company, status, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?)'
    ),
    byId: db.prepare('SELECT * FROM customers WHERE id = ?'),
    list: db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM licenses l WHERE l.customer_id = c.id) AS license_count,
        (SELECT COALESCE(SUM(amount_cents),0) FROM deals d WHERE d.customer_id = c.id AND d.status = 'open') AS open_deal_cents,
        (SELECT COALESCE(SUM(amount_cents),0) FROM deals d WHERE d.customer_id = c.id AND d.status = 'won') AS won_deal_cents
      FROM customers c
      WHERE (? = '' OR instr(lower(c.name), lower(?)) > 0
                 OR instr(lower(c.email), lower(?)) > 0
                 OR instr(lower(c.company), lower(?)) > 0)
        AND (? = '' OR c.status = ?)
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT ?
    `),
    patchSql: (fields) => db.prepare(`UPDATE customers SET ${fields.map((f) => f + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`),
    deleteCustomer: db.prepare('DELETE FROM customers WHERE id = ?'),
    unlinkLicenses: db.prepare('UPDATE licenses SET customer_id = NULL WHERE customer_id = ?'),
    licensesOf: db.prepare(
      'SELECT id, key, expiry_type, expires_at, status, note, created_at, last_validated_at FROM licenses WHERE customer_id = ? ORDER BY id DESC LIMIT 100'
    ),
    insertDeal: db.prepare(
      "INSERT INTO deals (customer_id, title, amount_cents, currency, status, created_at, closed_at) VALUES (?,?,?,?,'open',?,NULL)"
    ),
    dealById: db.prepare('SELECT * FROM deals WHERE id = ?'),
    dealsOf: db.prepare('SELECT * FROM deals WHERE customer_id = ? ORDER BY created_at DESC, id DESC LIMIT 100'),
    patchDealSql: (fields) => db.prepare(`UPDATE deals SET ${fields.map((f) => f + ' = ?').join(', ')} WHERE id = ?`),
    keyById: db.prepare('SELECT id FROM licenses WHERE id = ?'),
    linkKey: db.prepare('UPDATE licenses SET customer_id = ? WHERE id = ?'),
    // CEO aggregates
    customerCounts: db.prepare('SELECT status, COUNT(*) n FROM customers GROUP BY status'),
    // `where` is an internal constant (never user input) — see ceoSnapshot
    dealAgg: (where) => db.prepare(`SELECT COUNT(*) count, COALESCE(SUM(amount_cents),0) amountCents FROM deals WHERE ${where}`),
    licenseTotals: db.prepare(
      "SELECT COUNT(*) total, COALESCE(SUM(CASE WHEN status = 'active' AND expires_at > ? THEN 1 ELSE 0 END),0) active, COALESCE(SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END),0) issued30d FROM licenses"
    ),
  };

  // ── customers ────────────────────────────────────────────────
  function createCustomer(input = {}) {
    const now = Date.now();
    const row = {
      name: cleanName(input.name),
      email: cleanEmail(input.email),
      company: cleanCompany(input.company),
      status: cleanStatus(input.status, CUSTOMER_STATUS, 'lead'),
      notes: cleanNotes(input.notes),
    };
    const id = db.tx(() => {
      const info = q.insertCustomer.run(row.name, row.email, row.company, row.status, row.notes, now, now);
      const newId = Number(info.lastInsertRowid);
      audit.record('admin', 'customer.create', String(newId), { status: row.status });
      return newId;
    });
    return getCustomer(id);
  }

  function getCustomer(idRaw) {
    const id = parseId(idRaw);
    const customer = q.byId.get(id);
    if (!customer) throw new RavenError('NOT_FOUND', 'customer');
    return {
      customer,
      deals: q.dealsOf.all(id),
      licenses: q.licensesOf.all(id),
    };
  }

  function listCustomers({ q: search = '', status = '', limit = 100 } = {}) {
    const s = String(search).slice(0, 120);
    const st = status && CUSTOMER_STATUS.includes(String(status)) ? String(status) : '';
    const lim = Math.min(Math.max(1, Number(limit) || 100), 500);
    return { customers: q.list.all(s, s, s, s, st, st, lim) };
  }

  function updateCustomer(idRaw, patch = {}) {
    const id = parseId(idRaw);
    if (!q.byId.get(id)) throw new RavenError('NOT_FOUND', 'customer');
    // whitelist — unknown fields are silently dropped, never persisted
    const allowed = ['name', 'email', 'company', 'status', 'notes'];
    const values = [];
    const fields = [];
    if ('name' in patch) { fields.push('name'); values.push(cleanName(patch.name)); }
    if ('email' in patch) { fields.push('email'); values.push(cleanEmail(patch.email)); }
    if ('company' in patch) { fields.push('company'); values.push(cleanCompany(patch.company)); }
    // empty status = field absent (no-op) — never a silent reset to 'lead'
    if ('status' in patch && patch.status !== '' && patch.status !== null && patch.status !== undefined) {
      fields.push('status'); values.push(cleanStatus(patch.status, CUSTOMER_STATUS, 'lead'));
    }
    if ('notes' in patch) { fields.push('notes'); values.push(cleanNotes(patch.notes)); }
    for (const k of Object.keys(patch)) {
      if (!allowed.includes(k)) { /* dropped by design */ }
    }
    if (fields.length === 0) return getCustomer(id);
    db.tx(() => {
      q.patchSql(fields).run(...values, Date.now(), id);
      audit.record('admin', 'customer.update', String(id), { fields });
    });
    return getCustomer(id);
  }

  function deleteCustomer(idRaw) {
    const id = parseId(idRaw);
    if (!q.byId.get(id)) throw new RavenError('NOT_FOUND', 'customer');
    db.tx(() => {
      q.unlinkLicenses.run(id);     // licenses survive — only the link clears
      q.deleteCustomer.run(id);     // cascades deals via FK
      audit.record('admin', 'customer.delete', String(id), {});
    });
    return { ok: true };
  }

  // ── deals ────────────────────────────────────────────────────
  function createDeal(customerIdRaw, input = {}) {
    const customerId = parseId(customerIdRaw);
    if (!q.byId.get(customerId)) throw new RavenError('NOT_FOUND', 'customer');
    const title = cleanTitle(input.title);
    const amountCents = cleanAmount(input.amountCents ?? 0);
    const currency = cleanCurrency(input.currency);
    const id = db.tx(() => {
      const info = q.insertDeal.run(customerId, title, amountCents, currency, Date.now());
      const newId = Number(info.lastInsertRowid);
      audit.record('admin', 'deal.create', String(newId), { customerId, amountCents, currency });
      return newId;
    });
    return { deal: q.dealById.get(id) };
  }

  function updateDeal(idRaw, patch = {}) {
    const id = parseId(idRaw);
    const deal = q.dealById.get(id);
    if (!deal) throw new RavenError('NOT_FOUND', 'deal');
    const fields = [];
    const values = [];
    let nextStatus = deal.status;
    if ('status' in patch) {
      nextStatus = cleanStatus(patch.status, DEAL_STATUS, deal.status);
      fields.push('status'); values.push(nextStatus);
      // close timestamp tracks the win/loss moment; reopening clears it
      if (nextStatus !== 'open' && deal.status === 'open') { fields.push('closed_at'); values.push(Date.now()); }
      if (nextStatus === 'open' && deal.status !== 'open') { fields.push('closed_at'); values.push(null); }
    }
    if ('title' in patch) { fields.push('title'); values.push(cleanTitle(patch.title)); }
    if ('amountCents' in patch) { fields.push('amount_cents'); values.push(cleanAmount(patch.amountCents)); }
    if (fields.length === 0) return { deal };
    db.tx(() => {
      q.patchDealSql(fields).run(...values, id);
      audit.record('admin', 'deal.update', String(id), { status: nextStatus });
    });
    return { deal: q.dealById.get(id) };
  }

  // ── key ↔ customer ───────────────────────────────────────────
  function linkKeyToCustomer(keyIdRaw, customerIdRaw) {
    const keyId = parseId(keyIdRaw);
    if (!q.keyById.get(keyId)) throw new RavenError('NOT_FOUND', 'key');
    // missing field ≠ explicit null — a bare {} must never silently unlink
    if (customerIdRaw === undefined) {
      throw new RavenError('INVALID_ARGUMENT', 'customerId required (null to unlink)');
    }
    if (customerIdRaw === null) {
      db.tx(() => {
        q.linkKey.run(null, keyId);
        audit.record('admin', 'key.customer', String(keyId), { customerId: null });
      });
      return { ok: true, customerId: null };
    }
    const customerId = parseId(customerIdRaw);
    if (!q.byId.get(customerId)) throw new RavenError('NOT_FOUND', 'customer');
    db.tx(() => {
      q.linkKey.run(customerId, keyId);
      audit.record('admin', 'key.customer', String(keyId), { customerId });
    });
    return { ok: true, customerId };
  }

  // ── CEO snapshot ─────────────────────────────────────────────
  function ceoSnapshot({ validations24h, builds, federation }, mode) {
    const now = Date.now();
    const day = 86_400_000;
    const counts = { total: 0, lead: 0, active: 0, churned: 0 };
    for (const row of q.customerCounts.all()) {
      counts.total += row.n;
      if (row.status in counts) counts[row.status] = row.n;
    }
    const agg = (where, ...args) => q.dealAgg(where).get(...args);
    const won = agg("status = 'won'");
    const open = agg("status = 'open'");
    const lost = agg("status = 'lost'");
    const won30d = agg("status = 'won' AND closed_at > ?", now - 30 * day);
    const lic = q.licenseTotals.get(now, now - 30 * day);
    const auditOk = audit.verify().ok;
    return {
      mode,
      customers: counts,
      deals: {
        open: { count: open.count, amountCents: open.amountCents },
        won: { count: won.count, amountCents: won.amountCents },
        lost: { count: lost.count, amountCents: lost.amountCents },
        won30d: { count: won30d.count, amountCents: won30d.amountCents },
      },
      licenses: { total: lic.total, active: lic.active, issued30d: lic.issued30d },
      validations24h,
      revenue: { wonAllTimeCents: won.amountCents, won30dCents: won30d.amountCents },
      health: { auditOk, builds, federation },
      generatedAt: now,
    };
  }

  return {
    createCustomer, getCustomer, listCustomers, updateCustomer, deleteCustomer,
    createDeal, updateDeal, linkKeyToCustomer, ceoSnapshot,
    CUSTOMER_STATUS, DEAL_STATUS,
  };
}
