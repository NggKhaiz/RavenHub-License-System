/**
 * P8.4 / E — WebDAV client (RFC 4918 subset) over fetch. Zero deps.
 *
 * Security posture:
 *  - endpoint MUST be https:// (http rejected — loopback allowed only for
 *    tests via allowLoopback)
 *  - Basic auth built from app-specific password; NEVER logged (redact())
 *  - every network op has a timeout; retries belong to the caller (push)
 *  - PUT→verify(len)→MOVE = atomic-ish publish; tmp always cleaned on fail
 */

const TIMEOUT_MS = 15000;

/** assertSecureEndpoint — https-only gate (throws DAV_INSECURE_URL). */
export function assertSecureEndpoint(raw, { allowLoopback = false } = {}) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('DAV_BAD_URL');
  }
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(allowLoopback && loopback)) {
    throw new Error('DAV_INSECURE_URL');
  }
  if (u.username || u.password) throw new Error('DAV_CRED_IN_URL'); // creds belong in header
  return u;
}

/** redact — safe-for-logs view of a DAV config. */
export function redact(cfg = {}) {
  const endpoint = String(cfg.endpoint || '');
  let host = endpoint;
  try { host = new URL(endpoint).host; } catch { /* keep raw */ }
  return {
    endpoint: host,
    username: cfg.username || '',
    appPassword: '***',
    basePath: cfg.basePath || '',
    hasPin: Boolean(cfg.pinSha256),
    schedule: cfg.schedule || null,
  };
}

function authHeader(cfg) {
  const cred = `${cfg.username}:${cfg.appPassword}`;
  return `Basic ${Buffer.from(cred, 'utf8').toString('base64')}`;
}

async function davFetch(cfg, url, opts = {}, { allowLoopback = false } = {}) {
  assertSecureEndpoint(url, { allowLoopback });
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...opts,
      headers: {
        Authorization: authHeader(cfg),
        ...(opts.headers || {}),
      },
      signal: ctrl.signal,
      redirect: 'manual',
    });
    return res;
  } finally {
    clearTimeout(t);
  }
}

// trimEdges — linear slash trim (no regex): polynomial-ReDoS-safe even on
// adversarial names made of thousands of '/' (CodeQL CWE-730).
function trimEdges(s, fromStart) {
  const str = String(s);
  let i = 0;
  let j = str.length;
  if (fromStart) {
    while (i < j && str.charCodeAt(i) === 47) i++;
    return str.slice(i);
  }
  while (j > i && str.charCodeAt(j - 1) === 47) j--;
  return str.slice(0, j);
}

function joinPath(basePath, name) {
  const b = trimEdges(basePath, false);
  const n = trimEdges(name, true);
  if (!n) return b + '/';
  if (b === '') return `/${n}`;
  return `${b}/${n}`;
}

/** davPropfindDepth1 — list children (names + sizes when provided). */
export async function davPropfindDepth1(cfg, dirPath, opts = {}) {
  const url = new URL(joinPath(cfg.basePath, dirPath), cfg.endpoint).toString();
  const res = await davFetch(cfg, url, {
    method: 'PROPFIND',
    headers: { Depth: '1', 'Content-Type': 'application/xml' },
    body: `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getcontentlength/><d:resourcetype/></d:prop></d:propfind>`,
  }, opts);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`DAV_PROPFAIL_${res.status}`);
  const xml = await res.text();
  const entries = [];
  const re = /<d:href>([^<]+)<\/d:href>[\s\S]*?(?:<d:getcontentlength>(\d+)<\/d:getcontentlength>)?/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const href = decodeURIComponent(m[1]);
    const base = url.replace(/\/+$/, '');
    if (href.replace(/\/+$/, '') === base) continue; // self
    const name = href.split('/').filter(Boolean).pop() || '';
    if (!name || name.startsWith('.')) continue;
    entries.push({ name, size: m[2] ? Number(m[2]) : null });
  }
  return entries;
}

/** davPut — raw upload (caller verifies length before MOVE). */
export async function davPut(cfg, name, body, opts = {}) {
  const url = new URL(joinPath(cfg.basePath, name), cfg.endpoint).toString();
  const res = await davFetch(cfg, url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body,
  }, opts);
  if (!res.ok && res.status !== 201 && res.status !== 204) {
    throw new Error(`DAV_PUT_${res.status}`);
  }
  return res;
}

/** davHead — content-length check (post-PUT verify). */
export async function davHead(cfg, name, opts = {}) {
  const url = new URL(joinPath(cfg.basePath, name), cfg.endpoint).toString();
  const res = await davFetch(cfg, url, { method: 'HEAD' }, opts);
  if (!res.ok) throw new Error(`DAV_HEAD_${res.status}`);
  const len = res.headers.get('content-length');
  return { length: len === null ? null : Number(len), etag: res.headers.get('etag') };
}

/** davGet — download bytes (pull/restore path). */
export async function davGet(cfg, name, opts = {}) {
  const url = new URL(joinPath(cfg.basePath, name), cfg.endpoint).toString();
  const res = await davFetch(cfg, url, { method: 'GET' }, opts);
  if (!res.ok) throw new Error(`DAV_GET_${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const len = res.headers.get('content-length');
  if (len !== null && Number(len) !== buf.length) throw new Error('DAV_LEN_MISMATCH');
  return buf;
}

/** davMove — atomic publish: Destination must be same-origin path. */
export async function davMove(cfg, fromName, toName, opts = {}) {
  const from = new URL(joinPath(cfg.basePath, fromName), cfg.endpoint).toString();
  const destUrl = new URL(joinPath(cfg.basePath, toName), cfg.endpoint);
  const res = await davFetch(cfg, from, {
    method: 'MOVE',
    headers: { Destination: destUrl.toString(), Overwrite: 'T' },
  }, opts);
  if (!res.ok && res.status !== 201 && res.status !== 204) {
    throw new Error(`DAV_MOVE_${res.status}`);
  }
  return res;
}

/** davDelete — prune old backups (always ok on 404). */
export async function davDelete(cfg, name, opts = {}) {
  const url = new URL(joinPath(cfg.basePath, name), cfg.endpoint).toString();
  const res = await davFetch(cfg, url, { method: 'DELETE' }, opts);
  if (!res.ok && res.status !== 404) throw new Error(`DAV_DELETE_${res.status}`);
  return res;
}

/**
 * davTest — connectivity probe: PROPFIND on basePath (or endpoint root).
 * Returns { ok, entries } — used by POST /dav/test before saving config.
 */
export async function davTest(cfg, opts = {}) {
  assertSecureEndpoint(cfg.endpoint, opts);
  if (!cfg.username || !cfg.appPassword) throw new Error('DAV_CREDS_MISSING');
  const entries = await davPropfindDepth1(cfg, '', opts);
  return { ok: true, entries: entries.length };
}

/**
 * pushVerified — PUT → length verify → MOVE → prune. Retries handled by
 * caller; this function is single-attempt and fail-closed (tmp deleted on
 * any failure so no half-published file remains visible).
 */
export async function pushVerified(cfg, finalName, body, { keep = 7, ...opts } = {}) {
  const tmpName = `.tmp-${finalName}-${Date.now().toString(36)}`;
  try {
    await davPut(cfg, tmpName, body, opts);
    const head = await davHead(cfg, tmpName, opts);
    if (head.length !== null && head.length !== body.length) {
      throw new Error('DAV_VERIFY_LEN');
    }
    await davMove(cfg, tmpName, finalName, opts);
  } catch (e) {
    try { await davDelete(cfg, tmpName, opts); } catch { /* best-effort */ }
    throw e;
  }
  // prune oldest (names are timestamped → lexicographic = chronological)
  try {
    const all = await davPropfindDepth1(cfg, '', opts);
    const backups = all
      .filter((e) => e.name.startsWith('backup-') && !e.name.startsWith('.'))
      .sort((a, b) => b.name.localeCompare(a.name)); // newest first
    for (const stale of backups.slice(keep)) {
      await davDelete(cfg, stale.name, opts);
    }
  } catch { /* prune is best-effort — never fail the push after publish */ }
  return { name: finalName, bytes: body.length };
}

/** retry — exponential backoff wrapper (1s/4s/16s), non-retryable codes pass through. */
export async function withRetry(fn, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const msg = String(e.message || '');
      // client errors won't heal by retrying
      if (/DAV_INSECURE|DAV_BAD_URL|DAV_CREDS|DAV_CRED_IN_URL|_401|_403|_404|_400/.test(msg)) throw e;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1000 * 4 ** i));
    }
  }
  throw lastErr;
}
