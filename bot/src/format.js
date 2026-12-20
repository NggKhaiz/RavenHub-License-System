/**
 * Response formatting — Telegram HTML parse_mode safe by construction:
 * EVERY dynamic value passes esc() before it reaches the message text.
 * Lists are capped (Telegram hard limit =4096 chars per message).
 */

const TG_LIMIT = 4000;

/** Escape the 5 characters that matter in Telegram HTML mode. */
export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function trunc(s, n = 40) {
  const str = String(s ?? '');
  return str.length <= n ? str : `${str.slice(0, n - 1)}…`;
}

/** Short local time for audit rows: '12-09 14:33'. */
export function shortTs(ms) {
  const d = new Date(Number(ms) || 0);
  if (Number.isNaN(d.getTime())) return '?';
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function expiryLabel(row) {
  const left = Number(row.expires_at) - Date.now();
  if (row.status !== 'active') return String(row.status);
  if (left <= 0) return 'expired';
  const d = Math.floor(left / 86_400_000);
  if (d >= 1) return `${d}d left`;
  const h = Math.floor(left / 3_600_000);
  return h >= 1 ? `${h}h left` : `${Math.max(1, Math.floor(left / 60_000))}m left`;
}

export function fmtStatusCard(stats, health) {
  const b = stats.builds || {};
  return [
    '<b>📊 FoxForge status</b>',
    `mode: <code>${esc(stats.mode)}</code> · server: <code>${esc(health?.status || '?')}</code> · uptime: ${esc(fmtUptime(health?.uptime))}`,
    `licenses: <b>${esc(stats.total)}</b> total · <b>${esc(stats.active)}</b> active · apps: <b>${esc(stats.apps)}</b>`,
    `validations24h: ${esc(stats.validations24h)} · builds: ${esc(b.done || 0)} done / ${esc(b.failed || 0)} failed / ${esc(b.pending || 0)} pending (cap ${esc(b.capacity ?? '?')})`,
    `federation: ${esc(stats.federation?.nodes ?? 0)} node(s)`,
  ].join('\n');
}

export function fmtUptime(sec) {
  const s = Number(sec) || 0;
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${m}m`;
  return `${m}m${s % 60}s`;
}

export function fmtApps(apps) {
  if (!apps?.length) return '📭 No apps yet — create one in the panel.';
  const lines = ['<b>📦 Apps</b>'];
  for (const a of apps.slice(0, 30)) {
    lines.push(
      `• <code>${esc(a.slug)}</code> — ${esc(trunc(a.name, 24))} · prefix <code>${esc(a.key_prefix)}</code> · ${esc(a.default_devices)} dev · ${esc(a.status)}`,
    );
  }
  if (apps.length > 30) lines.push(`… +${apps.length - 30} more`);
  return lines.join('\n');
}

export function fmtKeys(keys, { slug = '', cap = 25 } = {}) {
  if (!keys?.length) return '📭 No keys.';
  const lines = [`<b>🔑 Keys${slug ? ` · ${esc(slug)}` : ''}</b> (${keys.length})`];
  for (const k of keys.slice(0, cap)) {
    const app = k.app_slug ? `${esc(k.app_slug)} · ` : '';
    lines.push(
      `#${esc(k.id)} · ${app}${esc(k.key)} · ${esc(expiryLabel(k))} · ${esc(k.max_devices)}dev · ${esc(k.status)}`,
    );
  }
  if (keys.length > cap) {
    const hint = slug ? esc(slug) : '&lt;slug&gt;';
    lines.push(`… +${keys.length - cap} more — narrow with <code>/keys ${hint} &lt;limit&gt;</code>`);
  }
  const msg = lines.join('\n');
  return msg.length > TG_LIMIT ? `${msg.slice(0, TG_LIMIT - 20)}…` : msg;
}

export function fmtCreated(created) {
  if (!created?.length) return '⚠️ no keys returned';
  const lines = [`<b>✅ Created ${created.length} key(s)</b>`];
  for (const c of created.slice(0, 30)) {
    lines.push(`#${esc(c.id)} · <code>${esc(c.key)}</code> · ${esc(c.expiry_type)} · ${esc(c.max_devices)}dev`);
  }
  if (created.length > 30) lines.push(`… +${created.length - 30} more`);
  return lines.join('\n');
}

export function fmtAudit(entries) {
  if (!entries?.length) return '📭 Audit is empty.';
  const lines = ['<b>🧾 Audit (latest)</b>'];
  for (const e of entries.slice(0, 20)) {
    lines.push(
      `${esc(shortTs(e.ts))} · <code>${esc(e.action)}</code> · ${esc(trunc(e.actor, 16))} → ${esc(trunc(e.subject, 40))}`,
    );
  }
  if (entries.length > 20) lines.push(`… +${entries.length - 20} more`);
  return lines.join('\n');
}

export function fmtCustomers(list) {
  if (!list?.length) return '📭 No customers.';
  const lines = ['<b>👥 Customers</b>'];
  for (const c of list.slice(0, 20)) {
    lines.push(
      `#${esc(c.id)} · ${esc(trunc(c.name, 28))} · ${esc(c.status)}${c.company ? ` · ${esc(trunc(c.company, 24))}` : ''}`,
    );
  }
  if (list.length > 20) lines.push(`… +${list.length - 20} more`);
  return lines.join('\n');
}

export function fmtCeo(ceo) {
  const c = ceo.customers || {};
  const d = ceo.deals || {};
  const l = ceo.licenses || {};
  const h = ceo.health || {};
  const usd = (cents) => `$${((cents || 0) / 100).toFixed(2)}`;
  return [
    '<b>👑 CEO snapshot</b>',
    `mode: <code>${esc(ceo.mode)}</code> · audit chain: ${h.auditOk ? '✅' : '❌'}`,
    `customers: ${esc(c.total || 0)} · active ${esc(c.active || 0)} · lead ${esc(c.lead || 0)} · churned ${esc(c.churned || 0)}`,
    `deals: open ${esc(d.open?.count || 0)} (${esc(usd(d.open?.amountCents))}) · won ${esc(d.won?.count || 0)} (${esc(usd(d.won?.amountCents))}) · won30d ${esc(d.won30d?.count || 0)} (${esc(usd(d.won30d?.amountCents))})`,
    `licenses: ${esc(l.total || 0)} total · ${esc(l.active || 0)} active · ${esc(l.issued30d || 0)} new30d`,
    `validations24h: ${esc(ceo.validations24h)} · revenue won: ${esc(usd(ceo.revenue?.wonAllTimeCents))}`,
    `builds: ${esc(h.builds?.done || 0)} done / ${esc(h.builds?.failed || 0)} failed · fed: ${esc(h.federation?.nodes || 0)} node(s)`,
  ].join('\n');
}

/** Split into ≤4000-char chunks on newline boundaries (Telegram4096 hard cap). */
export function chunkMessage(text, limit = TG_LIMIT) {
  const s = String(text ?? '');
  if (s.length <= limit) return [s];
  const out = [];
  let rest = s;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest) out.push(rest);
  return out;
}
