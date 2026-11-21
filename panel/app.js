/* FoxForge panel — app logic (CSP: self only, no frameworks, no CDN). */
'use strict';

const $ = (id) => document.getElementById(id);
const API = '/api';
let token = null;

// Server errors are uniform { error: 'CODE' } (no message leak — security
// design). Map the codes users can actually hit to copy that names the
// problem and the recovery (craft-floor: errors name problem + recovery).
const ERROR_COPY = {
  UNAUTHORIZED: 'Session expired — sign in again.',
  RATE_LIMITED: 'Too many requests — wait a moment and retry.',
  QUEUE_FULL: 'Build queue is full — try again shortly.',
  SETUP_LOCKED: 'Setup already completed.',
  ORIGIN_REJECTED: 'Request blocked (origin mismatch).',
  NOT_FOUND: 'Not found.',
  INVALID_FORMAT: 'That input is not valid.',
  INTERNAL: 'Server error — try again.',
};

function friendlyError(err) {
  const code = err?.code || err?.message;
  if (ERROR_COPY[code]) return ERROR_COPY[code];
  if (typeof code === 'string' && code.startsWith('HTTP_')) return 'Request failed — try again.';
  return err?.message || 'Request failed — try again.';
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
// focus, active, disabled, loading, error) — also blocks double-submit.
async function withBusy(btn, run) {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    return await run();
  } finally {
    btn.disabled = false;
  }
}

async function api(method, path, body, retry = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && retry && path !== '/auth/login') {
    // try refresh once (rotating cookie)
    const r = await fetch(API + '/auth/refresh', { method: 'POST' });
    if (r.ok) {
      token = (await r.json()).token;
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

// ── login ───────────────────────────────────────────────────────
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
  showLogin(false);
});

// ── data rendering ──────────────────────────────────────────────
function fmtDate(ms) {
  try { return new Date(ms).toISOString().slice(0, 16).replace('T', ' '); } catch { return '—'; }
}

async function refreshAll() {
  try {
    const [stats, audit, apps, keys] = await Promise.all([
      api('GET', '/stats'),
      api('GET', '/audit/verify'),
      api('GET', '/apps'),
      api('GET', '/keys?limit=100'),
    ]);
    $('st-total').textContent = stats.total;
    $('st-active').textContent = stats.active;
    $('st-apps').textContent = stats.apps;
    $('st-audit').textContent = audit.ok ? '✓' : '✗';
    $('st-audit').classList.toggle('ok', audit.ok);
    $('st-audit').classList.toggle('bad', !audit.ok);
    if (stats.builds) $('st-queue').textContent = `${stats.builds.pending + stats.builds.running} / ${stats.builds.capacity}`;
    if (stats.federation) $('st-fed').textContent = String(stats.federation.nodes ?? 0);
    $('st-v24').textContent = stats.validations24h ?? 0;

    // apps
    const appRows = apps.apps.map((a) => `<tr>
      <td>${esc(a.slug)}</td><td class="plain">${esc(a.name)}</td>
      <td class="col-hide">${esc(a.key_prefix)}</td>
      <td><span class="pill ${a.status === 'active' ? 'ok' : 'bad'}">${esc(a.status)}</span></td>
    </tr>`).join('');
    $('apps-table').querySelector('tbody').innerHTML = appRows;
    $('apps-empty').classList.toggle('hidden', apps.apps.length > 0);
    $('apps-tag').textContent = `${apps.apps.length} total`;

    // keys
    const keyRows = keys.keys.map((k) => {
      const expired = k.expires_at <= Date.now();
      const cls = k.status !== 'active' ? 'bad' : expired ? 'warn' : 'ok';
      const label = k.status !== 'active' ? k.status : expired ? 'expired' : 'active';
      return `<tr>
        <td>${esc(k.key)}</td>
        <td class="plain">${esc(k.app_slug || '—')}</td>
        <td class="col-hide">${fmtDate(k.expires_at)}</td>
        <td><span class="pill ${cls}">${label}</span>
          <span class="row-actions">
            <button class="ghost" data-act="reset" data-id="${k.id}">Reset HWID</button>
          </span>
        </td>
      </tr>`;
    }).join('');
    $('keys-table').querySelector('tbody').innerHTML = keyRows;
    $('keys-empty').classList.toggle('hidden', keys.keys.length > 0);
    $('keys-tag').textContent = `${keys.keys.length} shown`;
  } catch (err) {
    if (err.code !== 'UNAUTHORIZED') console.error(err);
  }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ── actions ─────────────────────────────────────────────────────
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
      await refreshAll();
    } catch (err) {
      console.error(err);
      toast(friendlyError(err), true);
    }
  });
});

$('key-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  withBusy(btn, async () => {
    try {
      const out = await api('POST', '/keys/generate', {
        slug: $('key-app').value.trim(),
        expiry: $('key-expiry').value,
        maxDevices: Number($('key-devices').value) || 1,
        count: Number($('key-count').value) || 1,
      });
      const first = out.created?.[0]?.key;
      toast(`Issued ${out.created.length} key${out.created.length > 1 ? 's' : ''}${first ? ` — ${first}` : ''}`);
      await refreshAll();
    } catch (err) {
      console.error(err);
      toast(friendlyError(err), true);
    }
  });
});

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act="reset"]');
  if (!btn) return;
  withBusy(btn, async () => {
    try {
      await api('POST', `/keys/${btn.dataset.id}/reset-hwid`, {});
      toast('HWID slots cleared.');
      await refreshAll();
    } catch (err) {
      console.error(err);
      toast(friendlyError(err), true);
    }
  });
});

// ── boot ────────────────────────────────────────────────────────
(async () => {
  try {
    // probe: do we have a valid refresh cookie?
    const r = await fetch(API + '/auth/refresh', { method: 'POST' });
    if (r.ok) {
      token = (await r.json()).token;
      const me = await api('GET', '/auth/me');
      showApp(me.username);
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
