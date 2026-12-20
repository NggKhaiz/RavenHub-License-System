/**
 * FoxForge admin API client — the bot is a regular admin client over HTTP
 * (same contract as the panel): Bearer JWT + rotating refresh cookie.
 *
 * Auth lifecycle:
 *   login()  → POST /api/auth/login {username,password[,totp]} → token + ff_rt cookie
 *   request() on 401 → POST /api/auth/refresh (cookie) → retry once
 *                  ↳ refresh dead (7d) → login() again → retry once
 *
 * Security: token/cookie/password never appear in errors or logs; every
 * fetch is bounded by AbortSignal.timeout; response JSON is size-bounded
 * by the server (express json limits) — we just never buffer streams.
 */
import { totp } from './totp.js';

export class ApiError extends Error {
  constructor(code, status = 0, retryAfterSec = 0) {
    super(code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

function cookieFrom(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const c of list) {
    const m = /^ff_rt=([^;]*)/.exec(c);
    if (m) return `ff_rt=${m[1]}`;
  }
  return null;
}

export function createApiClient({
  baseUrl,
  username,
  password,
  totpSecret = null,
  timeoutMs = 10_000,
  fetchImpl = globalThis.fetch,
}) {
  let token = '';
  let cookie = '';

  async function post(path, body, extraHeaders = {}) {
    const res = await fetchImpl(baseUrl + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...extraHeaders },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const setCookie = cookieFrom(res);
    if (setCookie) cookie = setCookie;
    let data = null;
    try {
      data = await res.json();
    } catch { /* empty body */ }
    return { res, data };
  }

  async function login() {
    const payload = { username, password };
    if (totpSecret) payload.totp = totp(totpSecret);
    const { res, data } = await post('/api/auth/login', payload);
    if (!res.ok) {
      if (data?.error === 'TOTP_REQUIRED') {
        throw new ApiError(
          'TOTP_REQUIRED — set FOXFORGE_ADMIN_TOTP_SECRET (base32) or use an account without2FA',
          res.status,
        );
      }
      throw new ApiError(data?.error || `HTTP_${res.status}`, res.status);
    }
    if (!data?.token) throw new ApiError('LOGIN_NO_TOKEN', res.status);
    token = data.token;
  }

  async function refresh() {
    if (!cookie) return false;
    const { res, data } = await post('/api/auth/refresh', {}, { Cookie: cookie });
    if (!res.ok || !data?.token) {
      cookie = '';
      return false;
    }
    token = data.token;
    return true;
  }

  /**
   * @param {'GET'|'POST'|'PATCH'|'DELETE'} method
   * @param {string} path  e.g. '/api/keys?limit=20'
   * @param {object} [body]
   * @param {boolean} [retry] internal: one auth-recovery attempt allowed
   */
  async function request(method, path, body, retry = true) {
    if (!token) await login();
    const res = await fetchImpl(baseUrl + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 401 && retry) {
      const recovered = (await refresh()) || (await login().then(() => true).catch(() => false));
      if (recovered) return request(method, path, body, false);
      throw new ApiError('UNAUTHORIZED', 401);
    }

    let data = null;
    try {
      data = await res.json();
    } catch { /* empty */ }
    if (!res.ok) {
      const retryAfter = Number(res.headers.get('retry-after')) || 0;
      throw new ApiError(data?.error || `HTTP_${res.status}`, res.status, retryAfter);
    }
    return data;
  }

  return {
    login,
    request,
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body),
    patch: (path, body) => request('PATCH', path, body),
    del: (path) => request('DELETE', path),
  };
}
