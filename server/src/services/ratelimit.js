/**
 * FoxForge rate limiting — sliding-window counters, in-memory, zero-dep.
 * Three layers: global (protect process), per-IP (anti-scan), per-route
 * (auth strict, validate generous). Fail-open is NEVER silent: 429 + Retry-After.
 */
export function createRateLimiter({ limitPerMin, windowMs = 60_000, sweepMs = 15_000 }) {
  /** @type {Map<string, number[]>} key -> timestamps */
  const hits = new Map();
  let sweepTimer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [k, arr] of hits) {
      const kept = arr.filter((t) => t > cutoff);
      if (kept.length === 0) hits.delete(k);
      else hits.set(k, kept);
    }
  }, sweepMs);
  sweepTimer.unref?.();

  function check(key) {
    const now = Date.now();
    const cutoff = now - windowMs;
    let arr = hits.get(key);
    if (!arr) { arr = []; hits.set(key, arr); }
    // drop old
    let i = 0;
    while (i < arr.length && arr[i] <= cutoff) i++;
    if (i > 0) arr.splice(0, i);
    if (arr.length >= limitPerMin) {
      const retryAfterMs = Math.max(1000, arr[0] + windowMs - now);
      return { ok: false, retryAfterSec: Math.ceil(retryAfterMs / 1000), remaining: 0 };
    }
    arr.push(now);
    return { ok: true, remaining: limitPerMin - arr.length };
  }

  return {
    check,
    get size() { return hits.size; },
    stop() { clearInterval(sweepTimer); },
  };
}

const looksV4 = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split('.').every((n) => Number(n) <= 255);
const looksV6 = (s) => s.includes(':') && /^[0-9a-fA-F:]+$/.test(s);

/** RFC1918/loopback/link-local/ULA — proxy-internal hops, never a client. */
function isPrivateHop(ip) {
  let v4 = ip;
  if (v4.toLowerCase().startsWith('::ffff:')) v4 = v4.slice(7);
  if (looksV4(v4)) {
    const [a, b] = v4.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  const l = ip.toLowerCase();
  if (l === '::1') return true;
  if (/^fe[89ab]/.test(l)) return true; // link-local fe80::/10
  if (/^f[cd]/.test(l)) return true;    // unique-local fc00::/7
  return false;
}

export function ipOf(req) {
  // NO trust-proxy spoofing by default: use socket address.
  // With TRUST_PROXY=1 (behind Render): proxies APPEND to X-Forwarded-For,
  // so the LEFTMOST entry is whatever the client wrote — reading it handed
  // every forged value its own rate-limit bucket (BUG-022). Walk RIGHT→LEFT
  // instead: the rightmost PUBLIC hop is the proxy-appended real client;
  // forged values sit to its left and are never reached.
  if (process.env.TRUST_PROXY === '1') {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.length > 0 && xff.length < 200) {
      const hops = xff.split(',').map((s) => s.trim()).filter(Boolean);
      for (let i = hops.length - 1; i >= 0; i--) {
        const hop = hops[i];
        if ((looksV4(hop) || looksV6(hop)) && !isPrivateHop(hop)) return hop;
      }
      // all hops private/unusable → rightmost (proxy-appended, not client-written)
      const last = hops[hops.length - 1];
      if (last && (looksV4(last) || looksV6(last))) return last;
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}
