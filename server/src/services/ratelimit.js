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

export function ipOf(req) {
  // NO trust-proxy spoofing by default: use socket address.
  // (Behind Render proxy, set TRUST_PROXY=1 to honor x-forwarded-for first hop.)
  if (process.env.TRUST_PROXY === '1') {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.length > 0 && xff.length < 200) {
      const first = xff.split(',')[0].trim();
      if (/^[0-9a-fA-F.:]+$/.test(first)) return first;
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}
