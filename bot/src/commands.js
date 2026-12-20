/**
 * Command registry — pure handlers over an injected api client, so tests
 * can drive every command with a mock. Validation happens BEFORE any
 * network call (zero-query fail, same discipline as the server hot path).
 *
 * Destructive ops (/revoke, /reset) require an explicit `confirm` arg —
 * stateless, auditable, no hidden two-step state.
 */
import {
  esc, fmtStatusCard, fmtApps, fmtKeys, fmtCreated, fmtAudit, fmtCustomers, fmtCeo,
} from './format.js';

export const EXPIRIES = new Set(['hourly', 'daily', 'weekly', 'monthly', 'lifetime']);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
const ID_RE = /^\d{1,12}$/;

export class UsageError extends Error {
  constructor(usage) {
    super(usage);
    this.name = 'UsageError';
    this.usage = usage;
  }
}

function intArg(raw, { min, max, label }) {
  if (!/^\d+$/.test(String(raw))) throw new UsageError(`${label} must be an integer ${min}..${max}`);
  const n = Number(raw);
  if (n < min || n > max) throw new UsageError(`${label} must be ${min}..${max}`);
  return n;
}

function idArg(raw) {
  if (!raw || !ID_RE.test(raw)) throw new UsageError('id must be a positive integer');
  return Number(raw);
}

function slugArg(raw) {
  if (!raw || !SLUG_RE.test(raw)) throw new UsageError('slug must match ^[a-z0-9][a-z0-9-]{1,47}$');
  return raw;
}

function cleanNote(parts) {
  const note = parts.join(' ').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (note.length > 100) throw new UsageError('note must be ≤100 chars');
  return note;
}

/** @type {Map<string, {help: string, usage: string, run: (ctx) => Promise<string>}>} */
export const COMMANDS = new Map();

const def = (name, help, usage, run) => COMMANDS.set(name, { help, usage, run });

def('help', 'list commands', '/help', async () => {
  const lines = ['<b>🤖 FoxForge bot — commands</b>'];
  for (const [, c] of COMMANDS) lines.push(`<code>${esc(c.usage)}</code> — ${esc(c.help)}`);
  lines.push('Destructive ops need a trailing <code>confirm</code>. Private chats only.');
  return lines.join('\n');
});

def('status', 'server stats + health', '/status', async ({ api }) => {
  const [stats, health] = await Promise.all([api.get('/api/stats'), api.get('/api/health')]);
  return fmtStatusCard(stats, health);
});

def('health', 'liveness only', '/health', async ({ api }) => {
  const h = await api.get('/api/health');
  return `<b>💚 health</b> · <code>${esc(h.status)}</code> · mode <code>${esc(h.mode)}</code> · uptime ${esc(h.uptime)}s`;
});

def('apps', 'list apps', '/apps', async ({ api }) => fmtApps((await api.get('/api/apps')).apps));

def('keys', 'list keys (optional slug + limit)', '/keys [slug] [limit]', async ({ api, args }) => {
  const slug = args[0] ? slugArg(args[0]) : '';
  const limit = args[1] ? intArg(args[1], { min: 1, max: 100, label: 'limit' }) : 25;
  const q = new URLSearchParams({ limit: String(limit) });
  if (slug) q.set('app', slug);
  const data = await api.get(`/api/keys?${q}`);
  return fmtKeys(data.keys, { slug, cap: limit });
});

def('gen', 'issue key(s)', '/gen <slug> [expiry] [count] [note]', async ({ api, args }) => {
  const slug = slugArg(args[0]);
  let i = 1;
  let expiry = 'monthly';
  if (EXPIRIES.has(args[i])) { expiry = args[i]; i += 1; }
  let count = 1;
  if (args[i] !== undefined && /^\d+$/.test(args[i])) {
    count = intArg(args[i], { min: 1, max: 100, label: 'count' });
    i += 1;
  }
  // whatever follows (or the first free word when expiry/count are omitted)
  // is the note — friendly UX: `/gen myapp customer-acme` just works
  const note = cleanNote(args.slice(i));
  const data = await api.post('/api/keys/generate', { slug, expiry, count, note: note || undefined });
  return fmtCreated(data.created);
});

def('freectl', 'toggle free claim (learner get-key) on/off', '/freectl <slug> on|off', async ({ api, args }) => {
  const slug = slugArg(args[0]);
  const mode = args[1];
  if (mode !== 'on' && mode !== 'off') throw new UsageError('usage: /freectl <slug> on|off');
  const data = await api.post(`/api/apps/${slug}/free-claim`, { mode: mode === 'on' ? 'open' : 'off' });
  const state = data.freeClaim === 'open' ? 'OPEN — learners can POST /v1/keys/claim' : 'OFF';
  return `🆓 free claim ${state} (${slug})`;
});

def('revoke', 'revoke a key (needs confirm)', '/revoke <id> confirm', async ({ api, args }) => {
  const id = idArg(args[0]);
  if (args[1] !== 'confirm') throw new UsageError(`revoke is permanent — run: /revoke ${id} confirm`);
  await api.post(`/api/keys/${id}/status`, { status: 'revoked' });
  return `🗑️ key #${id} revoked`;
});

def('suspend', 'suspend a key (reversible)', '/suspend <id>', async ({ api, args }) => {
  const id = idArg(args[0]);
  await api.post(`/api/keys/${id}/status`, { status: 'suspended' });
  return `⏸ key #${id} suspended`;
});

def('activate', 'reactivate a key', '/activate <id>', async ({ api, args }) => {
  const id = idArg(args[0]);
  await api.post(`/api/keys/${id}/status`, { status: 'active' });
  return `▶️ key #${id} active`;
});

def('reset', 'clear bound HWIDs (needs confirm)', '/reset <id> confirm', async ({ api, args }) => {
  const id = idArg(args[0]);
  if (args[1] !== 'confirm') throw new UsageError(`devices will be unbound — run: /reset ${id} confirm`);
  await api.post(`/api/keys/${id}/reset-hwid`, {});
  return `🧹 key #${id} HWIDs cleared`;
});

def('audit', 'recent audit entries', '/audit [limit]', async ({ api, args }) => {
  const limit = args[0] ? intArg(args[0], { min: 1, max: 100, label: 'limit' }) : 15;
  const data = await api.get(`/api/audit?limit=${limit}`);
  return fmtAudit(data.entries);
});

def('verify', 'audit chain integrity', '/verify', async ({ api }) => {
  const v = await api.get('/api/audit/verify');
  return v.ok
    ? `✅ audit chain OK — ${esc(v.checked)} entries checked`
    : `❌ audit chain BROKEN at entry #${esc(v.brokenAt)} (checked ${esc(v.checked)})`;
});

def('customers', 'list CRM customers', '/customers [limit]', async ({ api, args }) => {
  const limit = args[0] ? intArg(args[0], { min: 1, max: 100, label: 'limit' }) : 15;
  const data = await api.get(`/api/customers?limit=${limit}`);
  return fmtCustomers(data.customers);
});

def('ceo', 'CEO dashboard snapshot', '/ceo', async ({ api }) => fmtCeo(await api.get('/api/ceo')));
