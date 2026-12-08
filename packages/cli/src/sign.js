/**
 * P8.3 / C1 — request signing (CLI side).
 * Byte-parity with server-go/internal/httpapi/sign.go SignMessage:
 *
 *   msg  = `${method}|${path}|${ts}|${nonce}|${sha256hex(body)}`
 *   auth = hex(hmac-sha256(utf8(secret), utf8(msg)))
 *
 * Headers: X-FF-Auth / X-FF-Ts / X-FF-Nonce (24 hex, single-use).
 */
import { createHmac, createHash, randomBytes } from 'node:crypto';

/** signMessage — pure, exported for cross-language parity fixtures. */
export function signMessage(secret, method, path, ts, nonce, body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '', 'utf8');
  const sum = createHash('sha256').update(buf).digest('hex');
  const msg = `${method}|${path}|${ts}|${nonce}|${sum}`;
  return createHmac('sha256', Buffer.from(secret, 'utf8')).update(msg, 'utf8').digest('hex');
}

/**
 * signHeaders — full header set for one request.
 * @param secret per-session sign secret (login response → creds.json)
 * @returns Record<string,string> ready to spread into fetch headers
 */
export function signHeaders(secret, method, path, body) {
  const cleanPath = String(path).split('?')[0]; // query NOT covered (parity: URL.Path)
  const ts = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(12).toString('hex'); // 24 hex (16..64 window)
  return {
    'X-FF-Ts': String(ts),
    'X-FF-Nonce': nonce,
    'X-FF-Auth': signMessage(secret, method, cleanPath, ts, nonce, body ?? ''),
  };
}
