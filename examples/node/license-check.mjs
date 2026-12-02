#!/usr/bin/env node
/**
 * FOXFORGE example — license check (Node.js, zero deps, Node18+).
 *
 *   node license-check.mjs --server=http://127.0.0.1:5000 \
 *       --slug=my-app --key=FOX-... --hwid=$(node -e "console.log('ab'.repeat(32))")
 *
 * Flow: POST /api/v1/validate → { valid, reason?, expires_at? }.
 * Exit code0 = licensed ·1 = not licensed ·2 = usage/server error.
 */
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  })
);

if (args.help || !args.server || !args.slug || !args.key) {
  console.log('usage: node license-check.mjs --server=<url> --slug=<app> --key=<FOX-...> [--hwid=<64hex>]');
  console.log('  validates a FOXFORGE license key against a running server');
  process.exit(args.help ? 0 : 2);
}

const hwid = args.hwid || 'ab'.repeat(32); // real apps: hardware id of the machine
if (!/^[0-9a-f]{64}$/.test(hwid)) {
  console.error('hwid must be64 hex chars');
  process.exit(2);
}

try {
  const res = await fetch(`${args.server.replace(/\/$/, '')}/api/v1/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug: args.slug, key: args.key, hwid }),
  });
  if (res.status === 400) {
    // fail-closed precheck: bad/expired/revoked key → not licensed
    const err = await res.json().catch(() => ({}));
    console.log(`NOT LICENSED — ${err.error || 'invalid key'}`);
    process.exit(1);
  }
  if (!res.ok) {
    console.error(`server error: HTTP ${res.status}`);
    process.exit(2);
  }
  const data = await res.json();
  if (data.valid) {
    console.log(`VALID — expires: ${data.expires_at ? new Date(data.expires_at).toISOString() : 'never'}`);
    process.exit(0);
  }
  console.log(`NOT LICENSED — ${data.reason || 'invalid'}`);
  process.exit(1);
} catch (e) {
  console.error(`cannot reach server: ${e.message}`);
  process.exit(2);
}
