/**
 * FoxForge platform metrics — shared by /api/stats (admin) and /api/ceo
 * (executive dashboard). Read-only aggregates; prepared statements only.
 */

/** @param {import('../db/index.js').Db} db */
export function platformMetrics(db, config) {
  const now = Date.now();
  const validations24h = db.prepare(
    "SELECT COUNT(*) n FROM audit WHERE action LIKE 'license.validate%' AND ts > ?"
  ).get(now - 86_400_000).n;

  const bRows = db.prepare('SELECT status, COUNT(*) n FROM builds GROUP BY status').all();
  const builds = { pending: 0, running: 0, done: 0, failed: 0, total: 0, capacity: config.limits.buildQueueMax };
  for (const row of bRows) {
    if (row.status in builds) { builds[row.status] = row.n; builds.total += row.n; }
  }

  const fed = db.prepare('SELECT COUNT(*) n, MAX(last_seen_at) last FROM fed_nodes').get();
  return {
    validations24h,
    builds,
    federation: { nodes: fed.n || 0, lastSeen: fed.last || null },
  };
}

/**
 * P8.8 / I6 — structured operation log. One JSON line per event, no external
 * service (free-tier): {"ts":…,"evt":"…","dur_ms":…, …}. Greppable, shippable
 * anywhere later; stdout only.
 */
export function logOp(evt, durMs, extra = {}) {
  try {
    // stderr: stdout belongs to command output / bench --json payloads
    process.stderr.write(JSON.stringify({ ts: Date.now(), evt, dur_ms: Math.round(durMs), ...extra }) + '\n');
  } catch { /* logging must never break a request */ }
}
