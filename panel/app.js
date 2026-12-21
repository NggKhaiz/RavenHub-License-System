/* FoxForge panel: CEO dashboard, CRM, apps & keys (CSP: self only, no frameworks, no CDN). */
'use strict';

const $ = (id) => document.getElementById(id);
const API = '/api';
let token = null;
let view = 'dashboard';
let customers = [];          // cache for selects + table
let currentCustomerId = null;
let deleteArmed = false;
let deleteTimer = null;
let appsCache = [];         // {id, slug, ...}: fed + keys filters
const slugById = (id) => (appsCache.find((a) => a.id === id) || {}).slug || `#${id}`;

// Server errors are uniform { error: 'CODE' } (no message leak; security
// design). Map the codes users can actually hit to copy that names the
// problem and the recovery (craft-floor: errors name problem + recovery).
const ERROR_COPY = {
  UNAUTHORIZED: 'Session expired, sign in again.',
  RATE_LIMITED: 'Too many requests. Wait a moment and retry.',
  QUEUE_FULL: 'Build queue is full. Try again shortly.',
  SETUP_LOCKED: 'Setup already completed.',
  ORIGIN_REJECTED: 'Request blocked (origin mismatch).',
  NOT_FOUND: 'That record no longer exists.',
  INVALID_FORMAT: 'That input is not valid.',
  INVALID_ARGUMENT: 'One of the fields has an invalid value.',
  INTERNAL: 'Server error. Try again.',
  TOTP_INVALID: 'That 2FA code is wrong or expired. Check your authenticator app.',
  PAYLOAD_TOO_LARGE: 'That backup file is too large to restore.',
};

function friendlyError(err) {
  const code = err?.code || err?.message;
  if (ERROR_COPY[code]) return ERROR_COPY[code];
  if (typeof code === 'string' && code.startsWith('HTTP_')) return 'Request failed. Try again.';
  return err?.message || 'Request failed. Try again.';
}

function toast(msg, isErr = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('err', isErr);
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 3200);
}

// All interactive components ship a loading state (operate: default, hover,
// focus, active, disabled, loading, error); also blocks double-submit.
async function withBusy(btn, run) {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.classList.add('loading');
  btn.setAttribute('aria-busy', 'true');
  try {
    return await run();
  } finally {
    btn.disabled = false;
    btn.classList.remove('loading');
    btn.removeAttribute('aria-busy');
  }
}

// ── PLAN-MAX-HARDEN C2: single-flight refresh ──
// Concurrent 401s share ONE refresh round-trip: without this, parallel
// requests would race the rotating cookie (and server-side reuse
// detection) and bounce the admin to the login screen.
let refreshFlight = null;
async function doRefresh() {
  const r = await fetch(API + '/auth/refresh', { method: 'POST' });
  if (!r.ok) return false;
  token = (await r.json()).token;
  return true;
}

async function api(method, path, body, retry = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && retry && path !== '/auth/login' && path !== '/auth/password') {
    refreshFlight ||= doRefresh().finally(() => { refreshFlight = null; });
    const ok = await refreshFlight;
    if (ok) {
      return api(method, path, body, false);
    }
    showLogin(false);
    throw Object.assign(new Error('UNAUTHORIZED'), { code: 'UNAUTHORIZED' });
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP_${res.status}`);
    err.code = data?.error || `HTTP_${res.status}`;
    throw err;
  }
  return data;
}

// ── formatting ─────────────────────────────────────────────────
const moneyFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const fmtCents = (c) => moneyFmt.format((Number(c) || 0) / 100);
function fmtDate(ms) {
  try { return new Date(ms).toISOString().slice(0, 16).replace('T', ' '); } catch { return '–'; }
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ── views ───────────────────────────────────────────────────────
function showLogin(setupPossible) {
  $('app-view').classList.add('hidden');
  $('login-view').classList.remove('hidden');
  $('setup-btn').classList.toggle('hidden', !setupPossible);
  $('setup-hint').classList.toggle('hidden', !setupPossible);
}
function showApp(user) {
  $('login-view').classList.add('hidden');
  $('app-view').classList.remove('hidden');
  $('who-user').textContent = user;
}

function switchView(name, { fromUrl = false } = {}) {
  view = name;
  for (const sec of document.querySelectorAll('.view')) {
    sec.classList.toggle('hidden', sec.id !== `view-${name}`);
  }
  for (const btn of document.querySelectorAll('.navbtn')) {
    const active = btn.dataset.view === name;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
  // URL reflects state (deep-linkable views; web guidelines)
  if (!fromUrl) {
    const url = new URL(window.location.href);
    url.searchParams.set('view', name);
    history.replaceState(null, '', url);
  }
  if (name === 'customers') loadCustomers();
  if (name === 'dashboard') { refreshCeo(); loadFedNodes(); }
  if (name === 'audit') loadAudit();
  if (name === 'settings') loadSettings();
}

document.querySelector('.nav').addEventListener('click', (e) => {
  const btn = e.target.closest('.navbtn');
  if (btn) switchView(btn.dataset.view);
});

// ── CEO dashboard ───────────────────────────────────────────────
async function refreshCeo() {
  try {
    const ceo = await api('GET', '/ceo');
    $('ceo-rev30').textContent = fmtCents(ceo.revenue?.won30dCents);
    $('ceo-rev30n').textContent = `${ceo.deals.won30d.count} deal${ceo.deals.won30d.count === 1 ? '' : 's'} closed`;
    $('ceo-revall').textContent = fmtCents(ceo.revenue?.wonAllTimeCents);
    $('ceo-won-n').textContent = `${ceo.deals.won.count} won total`;
    $('ceo-open').textContent = fmtCents(ceo.deals.open.amountCents);
    $('ceo-open-n').textContent = `${ceo.deals.open.count} open · ${ceo.deals.lost.count} lost`;
    $('ceo-cust').textContent = ceo.customers.total;
    $('ceo-cust-split').textContent = `${ceo.customers.lead} lead · ${ceo.customers.active} active · ${ceo.customers.churned} churned`;
    $('ceo-lic').textContent = ceo.licenses.total;
    $('ceo-lic-sub').textContent = `${ceo.licenses.active} active · ${ceo.licenses.issued30d} issued in 30d`;
    $('ceo-v24').textContent = ceo.validations24h;
    $('ceo-v24-sub').textContent = 'client checks across all apps';
    $('ceo-audit').textContent = ceo.health.auditOk ? '✓' : '✗';
    $('ceo-audit').classList.toggle('ok', ceo.health.auditOk);
    $('ceo-audit').classList.toggle('bad', !ceo.health.auditOk);
    $('ceo-health').textContent = ceo.mode === 'central' ? 'central' : 'node';
    const b = ceo.health.builds;
    $('ceo-health-sub').textContent = `queue ${b.pending + b.running}/${b.capacity} · fed ${ceo.health.federation.nodes} node(s)`;

    const row = $('ceo-queue-row');
    row.innerHTML = `<td>${b.pending}</td><td>${b.running}</td><td>${b.done}</td><td>${b.failed}</td>`;
    $('ceo-queue-tag').textContent = `capacity ${b.capacity}`;
    // federation node list is rendered by loadFedNodes() (fed-table)
  } catch (err) {
    if (err.code !== 'UNAUTHORIZED') console.error(err);
  }
}

// ── customers (CRM) ─────────────────────────────────────────────
async function loadCustomers() {
  try {
    const d = await api('GET', '/customers?limit=200');
    customers = d.customers || [];
    renderCustomerTable();
    fillCustomerSelect();
    if (currentCustomerId) await openCustomer(currentCustomerId, { silent: true });
  } catch (err) {
    if (err.code !== 'UNAUTHORIZED') console.error(err);
  }
}

function renderCustomerTable() {
  const tbody = $('cust-table').querySelector('tbody');
  tbody.innerHTML = customers.map((c) => `<tr data-id="${c.id}">
    <td class="plain"><strong>${esc(c.name)}</strong>${c.company ? ` · ${esc(c.company)}` : ''}</td>
    <td class="plain col-hide">${esc(c.email || '–')}</td>
    <td><span class="pill ${c.status === 'active' ? 'ok' : c.status === 'churned' ? 'bad' : 'warn'}">${esc(c.status)}</span></td>
    <td>${c.license_count}</td>
    <td class="col-hide">${fmtCents(c.open_deal_cents)}</td>
    <td><button type="button" class="ghost" data-open="${c.id}">Open</button></td>
  </tr>`).join('');
  $('cust-empty').classList.toggle('hidden', customers.length > 0);
  $('cust-tag').textContent = `${customers.length} total`;
}

function fillCustomerSelect() {
  const sel = $('key-customer');
  const keep = sel.value;
  sel.innerHTML = '<option value="">None</option>' +
    customers.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  sel.value = keep;
}

async function openCustomer(id, { silent = false } = {}) {
  try {
    const d = await api('GET', `/customers/${id}`);
    currentCustomerId = d.customer.id;
    deleteArmed = false;
    $('cd-delete').textContent = 'Delete customer';
    $('cd-delete').classList.remove('danger');
    $('cd-delete-hint').hidden = true;
    $('cust-detail').hidden = false;
    $('cd-name').textContent = d.customer.name;
    $('cd-sub').textContent = `${d.customer.status} · since ${fmtDate(d.customer.created_at)}`;
    $('cd-status').value = d.customer.status;
    $('cd-notes').value = d.customer.notes || '';
    // deals
    $('cd-deals').innerHTML = d.deals.length === 0
      ? '<li class="plain" style="color:var(--overlay1)">No deals yet.</li>'
      : d.deals.map((dl) => `<li>
          <span class="grow">${esc(dl.title)}</span>
          <span class="amt">${fmtCents(dl.amount_cents)}</span>
          <span class="pill ${dl.status === 'won' ? 'ok' : dl.status === 'lost' ? 'bad' : 'warn'}">${esc(dl.status)}</span>
          <select data-deal="${dl.id}" aria-label="Deal status">
            ${['open', 'won', 'lost'].map((s) => `<option ${s === dl.status ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </li>`).join('');
    // licenses
    $('cd-licenses').innerHTML = d.licenses.length === 0
      ? '<li style="color:var(--overlay1)">No linked licenses.</li>'
      : d.licenses.map((l) => `<li>
          <span>${esc(l.key)}</span>
          <span class="pill ${l.status === 'active' ? 'ok' : 'bad'}">${esc(l.status)}</span>
          <span>${l.expires_at > Date.now() ? 'exp ' + fmtDate(l.expires_at) : 'expired'}</span>
        </li>`).join('');
    if (!silent) $('cust-detail').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch (err) {
    if (err.code === 'NOT_FOUND') { $('cust-detail').hidden = true; currentCustomerId = null; return; }
    if (!silent) toast(friendlyError(err), true);
  }
}

$('cust-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  withBusy(btn, async () => {
    try {
      const body = {
        name: $('cust-name').value.trim(),
        email: $('cust-email').value.trim(),
        company: $('cust-company').value.trim(),
        status: $('cust-status').value,
      };
      const d = await api('POST', '/customers', body);
      toast(`Customer “${d.customer.name}” added.`);
      $('cust-name').value = ''; $('cust-email').value = ''; $('cust-company').value = '';
      await loadCustomers();
      await openCustomer(d.customer.id);
    } catch (err) { toast(friendlyError(err), true); }
  });
});

$('cust-table').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-open]');
  if (btn) openCustomer(Number(btn.dataset.open));
});

$('cd-save').addEventListener('click', () => {
  withBusy($('cd-save'), async () => {
    if (!currentCustomerId) return;
    try {
      await api('PATCH', `/customers/${currentCustomerId}`, {
        status: $('cd-status').value,
        notes: $('cd-notes').value,
      });
      toast('Customer updated.');
      await loadCustomers();
    } catch (err) { toast(friendlyError(err), true); }
  });
});

$('cd-delete').addEventListener('click', () => {
  if (!currentCustomerId) return;
  if (!deleteArmed) {
    deleteArmed = true;
    $('cd-delete').textContent = 'Confirm delete';
    $('cd-delete').classList.add('danger');
    $('cd-delete-hint').hidden = false;
    clearTimeout(deleteTimer);
    deleteTimer = setTimeout(() => {
      deleteArmed = false;
      $('cd-delete').textContent = 'Delete customer';
      $('cd-delete').classList.remove('danger');
      $('cd-delete-hint').hidden = true;
    }, 5000);
    return;
  }
  withBusy($('cd-delete'), async () => {
    try {
      await api('DELETE', `/customers/${currentCustomerId}`);
      toast('Customer deleted. Licenses kept, link cleared.');
      currentCustomerId = null;
      $('cust-detail').hidden = true;
      await loadCustomers();
    } catch (err) { toast(friendlyError(err), true); }
  });
});

$('deal-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  withBusy(btn, async () => {
    if (!currentCustomerId) return;
    try {
      const usd = Number($('deal-amount').value);
      if (!Number.isFinite(usd) || usd < 0) throw Object.assign(new Error('amount'), { code: 'INVALID_ARGUMENT' });
      const amountCents = Math.round(usd * 100);
      await api('POST', `/customers/${currentCustomerId}/deals`, {
        title: $('deal-title').value.trim(),
        amountCents,
      });
      $('deal-title').value = ''; $('deal-amount').value = '';
      toast('Deal added.');
      await openCustomer(currentCustomerId, { silent: true });
      if (view === 'dashboard') refreshCeo();
    } catch (err) { toast(friendlyError(err), true); }
  });
});

$('cd-deals').addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-deal]');
  if (!sel) return;
  try {
    await api('PATCH', `/deals/${sel.dataset.deal}`, { status: sel.value });
    toast(`Deal marked ${sel.value}.`);
    await openCustomer(currentCustomerId, { silent: true });
    refreshCeo();
  } catch (err) { toast(friendlyError(err), true); await openCustomer(currentCustomerId, { silent: true }); }
});

// ── apps ────────────────────────────────────────────────────────
async function loadApps() {
  try {
    const apps = await api('GET', '/apps');
    appsCache = apps.apps;
    $('app-slug-list').innerHTML = apps.apps.map((a) => `<option value="${esc(a.slug)}">`).join('');
    const keepApp = $('keys-app').value;
    $('keys-app').innerHTML = '<option value="">All apps</option>' +
      apps.apps.map((a) => `<option value="${esc(a.slug)}">${esc(a.slug)}</option>`).join('');
    $('keys-app').value = keepApp || new URLSearchParams(window.location.search).get('app') || '';
    const rows = apps.apps.map((a) => `<tr>
      <td>${esc(a.slug)}</td><td class="plain">${esc(a.name)}</td>
      <td class="col-hide">${esc(a.key_prefix)}</td>
      <td><span class="pill ${a.status === 'active' ? 'ok' : 'bad'}">${esc(a.status)}</span></td>
    </tr>`).join('');
    $('apps-table').querySelector('tbody').innerHTML = rows;
    $('apps-empty').classList.toggle('hidden', apps.apps.length > 0);
    $('apps-tag').textContent = `${apps.apps.length} total`;
  } catch (err) { if (err.code !== 'UNAUTHORIZED') console.error(err); }
}

$('app-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  withBusy(btn, async () => {
    try {
      const slug = await api('POST', '/apps', {
        name: $('app-name').value.trim(),
        prefix: $('app-prefix').value.trim() || 'FOX',
      });
      toast(`App “${slug.slug}” created.`);
      $('app-name').value = '';
      await loadApps();
    } catch (err) { toast(friendlyError(err), true); }
  });
});

// ── keys ────────────────────────────────────────────────────────
async function loadKeys() {
  try {
    const app = $('keys-app').value;
    const keys = await api('GET', `/keys?limit=100${app ? `&app=${encodeURIComponent(app)}` : ''}`);
    const rows = keys.keys.map((k) => {
      const expired = k.expires_at <= Date.now();
      const cls = k.status !== 'active' ? 'bad' : expired ? 'warn' : 'ok';
      const label = k.status !== 'active' ? k.status : expired ? 'expired' : 'active';
      const opts = ['<option value="">None</option>']
        .concat(customers.map((c) => `<option value="${c.id}" ${c.id === k.customer_id ? 'selected' : ''}>${esc(c.name)}</option>`))
        .join('');
      return `<tr>
        <td>${esc(k.key)}</td>
        <td class="plain col-hide">${esc(k.app_slug || '–')}</td>
        <td><select class="cust-select" data-key="${k.id}" aria-label="Customer for key">${opts}</select></td>
        <td class="col-hide">${fmtDate(k.expires_at)}</td>
        <td><span class="pill ${cls}">${esc(label)}</span>
          <select class="cust-select" data-key-status="${k.id}" aria-label="Key status">
            ${['active', 'suspended', 'revoked'].map((st) => `<option ${st === k.status ? 'selected' : ''}>${st}</option>`).join('')}
          </select>
          <span class="row-actions">
            <button class="ghost" data-act="reset" data-id="${k.id}">Reset HWID</button>
          </span>
        </td>
      </tr>`;
    }).join('');
    $('keys-table').querySelector('tbody').innerHTML = rows;
    $('keys-empty').classList.toggle('hidden', keys.keys.length > 0);
    $('keys-tag').textContent = `${keys.keys.length} shown`;
  } catch (err) { if (err.code !== 'UNAUTHORIZED') console.error(err); }
}

$('keys-app').addEventListener('change', () => {
  const url = new URL(window.location.href);
  const v = $('keys-app').value;
  if (v) url.searchParams.set('app', v); else url.searchParams.delete('app');
  history.replaceState(null, '', url);
  loadKeys();
});

$('keys-table').addEventListener('change', async (e) => {
  const st = e.target.closest('select[data-key-status]');
  if (st) {
    try {
      await api('POST', `/keys/${st.dataset.keyStatus}/status`, { status: st.value });
      toast(`Key marked ${st.value}.`);
      await loadKeys();
    } catch (err) { toast(friendlyError(err), true); await loadKeys(); }
    return;
  }
  const sel = e.target.closest('select[data-key]');
  if (!sel) return;
  const id = Number(sel.dataset.key);
  const customerId = sel.value === '' ? null : Number(sel.value);
  try {
    await api('PATCH', `/keys/${id}/customer`, { customerId });
    toast(customerId ? `Linked to ${customers.find((c) => c.id === customerId)?.name || 'customer'}.` : 'Link cleared.');
    if (view === 'customers') loadCustomers();
  } catch (err) {
    toast(friendlyError(err), true);
    await loadKeys(); // revert select to server truth
  }
});

$('key-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  withBusy(btn, async () => {
    try {
      const body = {
        slug: $('key-app').value.trim(),
        expiry: $('key-expiry').value,
        maxDevices: Number($('key-devices').value) || 1,
        count: Number($('key-count').value) || 1,
      };
      const cid = $('key-customer').value;
      if (cid) body.customerId = Number(cid);
      const out = await api('POST', '/keys/generate', body);
      const first = out.created?.[0]?.key;
      toast(`Issued ${out.created.length} key${out.created.length > 1 ? 's' : ''}${first ? ` (${first})` : ''}`);
      await loadKeys();
    } catch (err) { toast(friendlyError(err), true); }
  });
});

document.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act="reset"]');
  if (!btn) return;
  withBusy(btn, async () => {
    try {
      await api('POST', `/keys/${btn.dataset.id}/reset-hwid`, {});
      toast('HWID slots cleared.');
      await loadKeys();
    } catch (err) { toast(friendlyError(err), true); }
  });
});

// ── audit ───────────────────────────────────────────────────────
async function loadAudit() {
  try {
    const [log, ver] = await Promise.all([
      api('GET', '/audit?limit=100'),
      api('GET', '/audit/verify'),
    ]);
    const tag = $('audit-verify-tag');
    tag.textContent = ver.ok ? `✓ verified · ${ver.count ?? '?'} entries` : '✗ chain broken';
    tag.classList.toggle('ok', ver.ok);
    tag.classList.toggle('bad', !ver.ok);
    $('audit-table').querySelector('tbody').innerHTML = log.entries.map((e) => `<tr>
      <td class="plain col-hide">${fmtDate(e.ts)}</td>
      <td>${esc(e.actor)}</td>
      <td><code>${esc(e.action)}</code></td>
      <td class="plain">${esc(e.subject)}</td>
      <td class="col-hide"><span class="audit-detail" title="${esc(e.detail)}">${esc(e.detail)}</span></td>
    </tr>`).join('');
    $('audit-empty').classList.toggle('hidden', log.entries.length > 0);
  } catch (err) { if (err.code !== 'UNAUTHORIZED') toast(friendlyError(err), true); }
}
$('audit-refresh').addEventListener('click', () => withBusy($('audit-refresh'), loadAudit));

// ── federation nodes (dashboard) ────────────────────────────────
async function loadFedNodes() {
  try {
    const d = await api('GET', '/federation/nodes');
    $('fed-table').querySelector('tbody').innerHTML = d.nodes.map((n) => `<tr>
      <td class="plain">${esc(n.name || 'node')}</td>
      <td class="plain col-hide"><code>${esc(n.id)}</code></td>
      <td>${esc(slugById(n.app_id))}</td>
      <td class="col-hide">${n.last_seen_at ? fmtDate(n.last_seen_at) : 'never'}</td>
    </tr>`).join('');
    $('fed-empty').classList.toggle('hidden', d.nodes.length > 0);
    $('ceo-fed-tag').textContent = `${d.nodes.length} total`;
  } catch (err) { if (err.code !== 'UNAUTHORIZED') console.error(err); }
}

$('fed-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  withBusy(btn, async () => {
    try {
      const out = await api('POST', '/federation/nodes', {
        slug: $('fed-app').value.trim(),
        name: $('fed-name').value.trim(),
      });
      const hint = $('fed-secret');
      hint.classList.remove('hidden');
      hint.textContent = `Node ${out.id} registered. Shared secret (copy it now, shown once): ${out.secret}`;
      $('fed-name').value = '';
      toast('Federation node registered.');
      await loadFedNodes();
    } catch (err) { toast(friendlyError(err), true); }
  });
});

// ── settings: password + 2FA ────────────────────────────────────
async function loadSettings() {
  try {
    const me = await api('GET', '/auth/me');
    $('set-username').textContent = me.username;
    const pill = $('set-totp');
    pill.textContent = me.totpEnabled ? 'enabled' : 'disabled';
    pill.classList.toggle('ok', me.totpEnabled);
    pill.classList.toggle('bad', !me.totpEnabled);
    if (me.totpEnabled) { $('totp-setup').classList.add('hidden'); $('totp-panel').hidden = true; }
    // password change needs a live 2FA code when 2FA is on (server enforces)
    $('pw-totp-wrap').classList.toggle('hidden', !me.totpEnabled);
    $('pw-totp').required = !!me.totpEnabled;
  } catch (err) { if (err.code !== 'UNAUTHORIZED') console.error(err); }
}

$('pw-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  withBusy(btn, async () => {
    const next = $('pw-next').value;
    if (next !== $('pw-confirm').value) { toast('New passwords do not match.', true); return; }
    try {
      const totp = $('pw-totp').value.trim();
      await api('POST', '/auth/password', { current: $('pw-current').value, next, ...(totp ? { totp } : {}) });
      toast('Password updated. Other devices were signed out.');
      $('pw-current').value = ''; $('pw-next').value = ''; $('pw-confirm').value = ''; $('pw-totp').value = '';
    } catch (err) {
      if (err.code === 'UNAUTHORIZED') toast('Current password is incorrect.', true);
      else if (err.code === 'TOTP_INVALID') toast('Enter the 6-digit code from your authenticator app.', true);
      else toast(friendlyError(err), true);
    }
  });
});

$('totp-setup').addEventListener('click', () => {
  withBusy($('totp-setup'), async () => {
    try {
      const d = await api('POST', '/totp/setup', {});
      $('totp-link').href = d.otpauth;
      $('totp-secret').textContent = d.secret;
      $('totp-panel').hidden = false;
      toast('Scan or tap the link in your authenticator app.');
    } catch (err) { toast(friendlyError(err), true); }
  });
});

$('totp-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  withBusy(btn, async () => {
    try {
      await api('POST', '/totp/enable', { code: $('totp-code').value.trim() });
      toast('Two-factor authentication is on.');
      $('totp-code').value = '';
      await loadSettings();
    } catch (err) { toast(friendlyError(err), true); }
  });
});

// ── backup / restore (free-plan survival) ─────────────────────────
$('backup-dl').addEventListener('click', () => withBusy($('backup-dl'), async () => {
  try {
    const res = await fetch(API + '/backup', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw Object.assign(new Error(data.error || `HTTP_${res.status}`),
        { code: data.error || `HTTP_${res.status}` });
    }
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `foxforge-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('Backup downloaded. Keep it safe before every deploy.');
  } catch (err) { toast(friendlyError(err), true); }
}));

$('backup-pick').addEventListener('click', () => $('backup-file').click());
$('backup-file').addEventListener('change', () => {
  const file = $('backup-file').files?.[0];
  $('backup-file').value = '';
  if (!file) return;
  const ok = confirm(
    'Restore replaces ALL data (keys, licenses, customers, audit history) ' +
    'and restarts the server. This session will end. Continue?');
  if (!ok) return;
  withBusy($('backup-pick'), async () => {
    try {
      let bundle;
      try { bundle = JSON.parse(await file.text()); }
      catch { throw Object.assign(new Error('INVALID_FORMAT'), { code: 'INVALID_FORMAT' }); }
      const res = await fetch(API + '/restore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ bundle }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw Object.assign(new Error(data.error || `HTTP_${res.status}`),
          { code: data.error || `HTTP_${res.status}` });
      }
      toast('Restored. The server is restarting on the restored data…');
      setTimeout(() => location.reload(), 2000);
    } catch (err) { toast(friendlyError(err), true); }
  });
});

// ── orchestration ───────────────────────────────────────────────
async function refreshAll() {
  await Promise.all([
    refreshCeo(), loadApps(), loadKeys(), loadFedNodes(),
    view === 'customers' ? loadCustomers() : Promise.resolve(),
  ]);
}

// ── login / boot ────────────────────────────────────────────────
const VALID_VIEWS = new Set(['dashboard', 'customers', 'apps', 'keys', 'audit', 'settings']);
function bootFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const v = params.get('view');
  const app = params.get('app');
  if (app) $('keys-app').value = app; // options fill after loadApps; keep value attempt
  switchView(VALID_VIEWS.has(v) ? v : 'dashboard', { fromUrl: true });
}
window.addEventListener('popstate', () => {
  if (token && !$('app-view').classList.contains('hidden')) bootFromUrl();
});

$('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  withBusy($('login-btn'), async () => {
    $('login-err').textContent = '';
    const body = {
      username: $('username').value.trim(),
      password: $('password').value,
    };
    if ($('totp').value) body.totp = $('totp').value.trim();
    try {
      const data = await api('POST', '/auth/login', body);
      token = data.token;
      showApp(data.username);
      bootFromUrl();
      await refreshAll();
    } catch (err) {
      if (err.code === 'TOTP_REQUIRED') {
        $('totp-wrap').classList.remove('hidden');
        $('login-err').textContent = 'Enter your 2FA code.';
      } else if (err.code === 'UNAUTHORIZED') {
        $('login-err').textContent = 'Invalid credentials.';
      } else {
        $('login-err').textContent = friendlyError(err);
      }
    }
  });
});

$('setup-btn').addEventListener('click', () => {
  withBusy($('setup-btn'), async () => {
    $('login-err').textContent = '';
    try {
      const data = await api('POST', '/auth/bootstrap', {
        username: $('username').value.trim(),
        password: $('password').value,
      });
      token = data.token;
      showApp(data.username);
      bootFromUrl();
      await refreshAll();
      toast('Admin account created. Welcome to FoxForge.');
    } catch (err) {
      $('login-err').textContent = friendlyError(err);
    }
  });
});

$('logout-btn').addEventListener('click', async () => {
  try { await api('POST', '/auth/logout'); } catch { /* ignore */ }
  token = null;
  currentCustomerId = null;
  showLogin(false);
});

(async () => {
  try {
    const r = await fetch(API + '/auth/refresh', { method: 'POST' });
    if (r.ok) {
      token = (await r.json()).token;
      const me = await api('GET', '/auth/me');
      showApp(me.username);
      bootFromUrl();
      await refreshAll();
      return;
    }
  } catch { /* fall through */ }
  // The setup button is always offered: the server answers SETUP_LOCKED
  // (surfaced as copy) when an admin already exists, so showing it costs
  // nothing and makes first-run discoverable without a probe endpoint.
  showLogin(true);
})();

// stats auto-refresh (light poll)
setInterval(() => { if (token && !$('app-view').classList.contains('hidden')) refreshAll(); }, 30000);
