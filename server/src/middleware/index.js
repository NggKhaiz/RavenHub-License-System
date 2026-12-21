/**
 * FoxForge middleware — security headers, auth guard, fail-closed errors.
 */
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { verifyJWT, sha256hex } from '../services/auth.js';

export function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  // API responses: never cacheable (no shared-cache poisoning of auth/validate)
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
  }
  // /docs is a cross-origin redirect to GitHub Pages — no document is
  // served from this origin there, so no CSP is attached (a CSP on the
  // redirect could otherwise leak onto the Pages document).
  if (req.path.startsWith('/panel') || req.path.startsWith('/site') || req.path === '/' || req.path === '/login') {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );
  }
  // HSTS in production — trust one-hop x-forwarded-proto behind Render/nginx proxy
  const isHttps = req.secure || (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-proto'] === 'https');
  if (process.env.NODE_ENV === 'production' && isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  // Strict Origin check on state-changing API calls (CSRF defense-in-depth;
  // browsers always attach Origin on cross-origin POST — mismatch → reject).
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.path.startsWith('/api/')) {
    const origin = req.headers.origin;
    if (origin && origin !== 'null') {
      let okOrigin = false;
      try { okOrigin = new URL(origin).host === req.headers.host; } catch { okOrigin = false; }
      if (!okOrigin) {
        res.status(403).json({ error: 'ORIGIN_REJECTED' });
        return;
      }
    }
  }
  next();
}

/** Bearer JWT guard. Attaches req.user = {sub, jti}. Fail-closed 401. */
export function requireJWT({ jwtSecret }) {
  return (req, res, next) => {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    const payload = token ? verifyJWT(token, jwtSecret) : null;
    if (!payload) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    req.user = payload;
    next();
  };
}

/** Refresh cookie guard (used only by refresh route). */
export function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      // decodeURIComponent THROWS URIError on malformed % sequences —
      // client-controlled input must not escape as a500 (BUG-042: fuzz
      // caught it at iteration 2). An undecodable cookie = no cookie.
      try {
        return decodeURIComponent(v.join('='));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export const REFRESH_COOKIE = 'ff_rt';

export function makeRefreshCookie(raw, maxAgeSec, secure) {
  return `${REFRESH_COOKIE}=${encodeURIComponent(raw)}; Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

/** Generic error handler — never leaks stack/SQL to clients. */
export function errorHandler(err, req, res, _next) {
  // body-parser failures — malformed/oversized JSON is client error, not 500
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'INVALID_FORMAT' });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'PAYLOAD_TOO_LARGE' });
    return;
  }
  const code = err?.code || err?.name;
  if (code === 'INVALID_FORMAT' || code === 'INVALID_ARGUMENT' || code === 'WEAK_PASSWORD' || code === 'UNSUPPORTED_TYPE') {
    res.status(400).json({ error: code });
    return;
  }
  if (['INVALID_KEY', 'HMAC_CHECK_FAILED', 'EXPIRED', 'DEVICE_LIMIT', 'NONCE_REUSED', 'LICENSE_SUSPENDED', 'LICENSE_DISABLED', 'LICENSE_REVOKED'].includes(code)) {
    res.status(400).json({ error: code });
    return;
  }
  if ([
    'AEAD_AUTH_FAILED', 'ECDH_FAILED', 'INVALID_SIGNATURE', 'ENVELOPE_VERSION',
    'KID_MISMATCH', 'PURPOSE_MISMATCH', 'KEY_MISMATCH', 'INVALID_FORMAT',
  ].includes(code)) {
    res.status(400).json({ error: code });
    return;
  }
  if (code === 'NOT_FOUND') {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  if (code === 'UNAUTHORIZED') {
    res.status(401).json({ error: 'UNAUTHORIZED' });
    return;
  }
  if (code === 'FORBIDDEN') {
    res.status(403).json({ error: 'FORBIDDEN' });
    return;
  }
  if (code === 'RATE_LIMITED') {
    res.status(429).json({ error: 'RATE_LIMITED', retryAfter: err.retryAfter });
    return;
  }
  if (code === 'QUEUE_FULL') {
    res.setHeader('Retry-After', '5');
    res.status(429).json({ error: 'QUEUE_FULL' });
    return;
  }
  // unexpected → generic 500 (log server-side only)
  console.error('[foxforge] 500', req.method, req.path, err?.message || err);
  res.status(500).json({ error: 'INTERNAL' });
}

export function notFound(req, res) {
  if (req.path.startsWith('/api/')) {
    res.status(404).json({ error: 'NOT_FOUND' });
  } else {
    res.status(404).type('text/plain').send('Not Found');
  }
}

/** Hash refresh token from cookie for DB lookup. */
export const refreshTokenHash = sha256hex;


// ── P8.3 / C1: request signing (parity with server-go httpapi/sign.go) ──

/** deriveSignSecret — HMAC(jwtSecret, token): both login and every request
 * can recompute it; nothing is stored. */
export function deriveSignSecret(jwtSecretHex, token) {
  return createHmac('sha256', Buffer.from(String(jwtSecretHex), 'hex'))
    .update(String(token), 'utf8').digest('hex');
}

/** captureRaw — express.json verify hook: keep exact bytes for the MAC. */
export function captureRaw(req, res, buf) { req.rawBody = buf; }

const _ffNonces = new Map(); // nonce → unix expiry
function ffNonceSeen(nonce, now) {
  if (_ffNonces.size > 20000) {
    for (const [k, exp] of _ffNonces) if (now >= exp) _ffNonces.delete(k);
  }
  const exp = _ffNonces.get(nonce);
  if (exp !== undefined && now < exp) return true;
  _ffNonces.set(nonce, now + 300);
  return false;
}

/** signVerify — enforce X-FF-* headers (fail-closed). Requires Bearer
 * token (sign secret derives from it) and req.rawBody for body methods —
 * route must use express.json({ verify: captureRaw }). */
export function signVerify({ jwtSecret }) {
  return (req, res, next) => {
    const ts = String(req.headers['x-ff-ts'] || '');
    const nonce = String(req.headers['x-ff-nonce'] || '');
    const auth = String(req.headers['x-ff-auth'] || '');
    if (!ts || !nonce || !auth) { res.status(401).json({ error: 'SIGN_MISSING' }); return; }
    const tsN = Number(ts);
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isInteger(tsN) || Math.abs(now - tsN) > 120) {
      res.status(401).json({ error: 'SIGN_STALE' }); return;
    }
    if (!/^[0-9a-fA-F]{16,64}$/.test(nonce)) {
      res.status(401).json({ error: 'SIGN_NONCE_INVALID' }); return;
    }
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) { res.status(401).json({ error: 'SIGN_MISSING' }); return; }
    if ((req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') && !req.rawBody) {
      res.status(401).json({ error: 'SIGN_NO_RAWBODY' }); return;
    }
    const body = req.rawBody || Buffer.alloc(0);
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    const sum = createHash('sha256').update(body).digest('hex');
    const secret = deriveSignSecret(jwtSecret, token);
    const expect = createHmac('sha256', secret)
      .update(`${req.method}|${path}|${tsN}|${nonce}|${sum}`, 'utf8').digest('hex');
    const a = Buffer.from(auth.toLowerCase(), 'utf8');
    const b = Buffer.from(expect, 'utf8');
    const macOk = a.length === b.length && timingSafeEqual(a, b);
    if (!macOk) { res.status(401).json({ error: 'SIGN_BAD' }); return; }
    if (ffNonceSeen(nonce.toLowerCase(), now)) {
      res.status(401).json({ error: 'SIGN_REPLAY' }); return;
    }
    next();
  };
}
