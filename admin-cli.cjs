#!/usr/bin/env node
// admin-cli.cjs — Quản lý license key từ xa qua HTTP admin API.
// Dùng:
//   node admin-cli.cjs create --tool m2_tool --customer "Nguyen Van A" --max 1 --days 365
//   node admin-cli.cjs revoke --key RVHZ-XXXX-XXXX-XXXX-XXXX
//   node admin-cli.cjs unrevoke --key RVHZ-XXXX-XXXX-XXXX-XXXX
//   node admin-cli.cjs reset-hwid --key RVHZ-... --hwid abc123
//   node admin-cli.cjs list
//   node admin-cli.cjs activations --key RVHZ-...
//
// Env: LICENSE_SERVER_URL (default http://localhost:4170), ADMIN_SECRET (required)
'use strict';

const SERVER = process.env.LICENSE_SERVER_URL || 'http://localhost:4170';
const SECRET = process.env.ADMIN_SECRET;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
    else out._.push(a);
  }
  return out;
}

async function call(method, urlPath, body) {
  if (!SECRET) {
    console.error('❌ Set ADMIN_SECRET env var (same value as on the server) before using admin-cli.');
    process.exit(1);
  }
  const res = await fetch(SERVER + urlPath, {
    method,
    headers: { 'content-type': 'application/json', 'x-admin-secret': SECRET },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { console.error(`❌ HTTP ${res.status}:`, data); process.exit(1); }
  return data;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  switch (cmd) {
    case 'create': {
      const result = await call('POST', '/admin/keys', {
        customerName: args.customer || null,
        toolId: args.tool,
        maxActivations: args.max ? parseInt(args.max, 10) : 1,
        expiresInDays: args.days ? parseInt(args.days, 10) : null,
      });
      console.log('✅ Key created — LƯU NGAY, sẽ không hiện lại:');
      console.log('   ' + result.rawKey);
      console.log(`   tool=${result.toolId} maxActivations=${result.maxActivations} expiresAt=${result.expiresAt ? new Date(result.expiresAt).toISOString() : 'never'}`);
      break;
    }
    case 'revoke': {
      const r = await call('POST', '/admin/keys/revoke', { licenseKey: args.key });
      console.log(r.ok ? '✅ Revoked' : '❌ Key not found');
      break;
    }
    case 'unrevoke': {
      const r = await call('POST', '/admin/keys/unrevoke', { licenseKey: args.key });
      console.log(r.ok ? '✅ Unrevoked' : '❌ Key not found');
      break;
    }
    case 'reset-hwid': {
      const r = await call('POST', '/admin/keys/reset-hwid', { licenseKey: args.key, hwid: args.hwid });
      console.log(r.ok ? '✅ HWID slot freed' : '⚠️  No matching activation found');
      break;
    }
    case 'list': {
      const rows = await call('GET', '/admin/keys');
      console.table(rows.map(r => ({
        preview: '...' + r.key_preview, customer: r.customer_name, tool: r.tool_id,
        max: r.max_activations, status: r.status,
        expires: r.expires_at ? new Date(r.expires_at).toISOString().slice(0, 10) : 'never',
      })));
      break;
    }
    case 'activations': {
      const rows = await call('GET', `/admin/keys/${encodeURIComponent(args.key)}/activations`);
      console.table(rows.map(r => ({
        hwid: r.hwid,
        activated: new Date(r.activated_at).toISOString(),
        lastSeen: new Date(r.last_seen_at).toISOString(),
      })));
      break;
    }
    case 'notes': {
      const r = await call('POST', '/admin/keys/notes', { licenseKey: args.key, notes: args.text || '' });
      console.log(r.ok ? '✅ Notes updated' : '❌ Key not found');
      break;
    }
    case 'clean-all': {
      if (args.confirm !== 'DELETE_EVERYTHING') {
        console.error('❌ Thêm --confirm DELETE_EVERYTHING để xác nhận xoá TOÀN BỘ database (không thể hoàn tác).');
        process.exit(1);
      }
      await call('POST', '/admin/clean-all', { confirm: 'DELETE_EVERYTHING' });
      console.log('✅ Đã xoá toàn bộ keys + activations.');
      break;
    }
    default:
      console.log('Usage: node admin-cli.cjs <create|revoke|unrevoke|reset-hwid|notes|clean-all|list|activations> [--flags]');
      process.exit(cmd ? 1 : 0);
  }
}

main().catch(err => { console.error('💥', err.message); process.exit(1); });
