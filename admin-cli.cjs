#!/usr/bin/env node
// admin-cli.cjs — CLI quản lý license keys (tạo key, revoke, unrevoke, reset HWID, xem stats)
'use strict';
const crypto = require('crypto');
const http = require('http');
const https = require('https');

const SERVER_URL = process.env.LICENSE_SERVER_URL || 'http://localhost:4170';
const ADMIN_SECRET = process.env.ADMIN_SECRET || (() => {
  const fs = require('fs');
  const path = require('path');
  const f = path.join(__dirname, 'admin-secret.local');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  console.error('❌ Không tìm thấy ADMIN_SECRET. Set env var hoặc tạo file admin-secret.local');
  process.exit(1);
})();

function post(path, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, SERVER_URL);
    const transport = u.protocol === 'https:' ? https : http;
    const data = Buffer.from(JSON.stringify(body));
    const req = transport.request(u, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': data.length, 'x-admin-secret': ADMIN_SECRET },
    }, res => {
      let chunks = '';
      res.on('data', c => chunks += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(chunks) }); }
        catch (e) { reject(new Error('Bad JSON')); }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function get(path) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, SERVER_URL);
    const transport = u.protocol === 'https:' ? https : http;
    const req = transport.get(u, { headers: { 'x-admin-secret': ADMIN_SECRET } }, res => {
      let chunks = '';
      res.on('data', c => chunks += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(chunks) }); }
        catch (e) { reject(new Error('Bad JSON')); }
      });
    });
    req.on('error', reject);
  });
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  
  if (!cmd || cmd === 'help') {
    console.log(`
Usage: node admin-cli.cjs <command> [options]

Commands:
  create --tool <toolId> --customer <name> [--max <n>] [--days <n>]
         Tạo key mới. Tool ID bắt buộc. Max activations mặc định = 1. Days trống = vĩnh viễn.
  
  list   Liệt kê tất cả keys đang hoạt động.
  
  stats  Xem thống kê tổng quan.
  
  revoke --key <RVHZ-...-XXXX>
         Thu hồi key.
  
  unrevoke --key <RVHZ-...-XXXX>
         Kích hoạt lại key đã thu hồi.
  
  reset-hwid --key <RVHZ-...-XXXX> --hwid <sha256>
         Reset HWID cho key.
  
  trash  Xem thùng rác (keys đã soft-delete).

Example:
  node admin-cli.cjs create --tool m2_tool --customer "Nguyen Van A" --max 2 --days 30
  node admin-cli.cjs revoke --key RVHZ-ABCD-EFGH-IJKL-MNOP
`);
    return;
  }
  
  const parseArgs = () => {
    const out = {};
    for (let i = 1; i < args.length; i++) {
      if (args[i].startsWith('--')) {
        const k = args[i].slice(2);
        out[k] = args[++i];
      }
    }
    return out;
  };
  
  try {
    if (cmd === 'create') {
      const o = parseArgs();
      if (!o.tool) throw new Error('Thiếu --tool <toolId>');
      const res = await post('/admin/keys', {
        toolId: o.tool,
        customerName: o.customer || '',
        maxActivations: parseInt(o.max, 10) || 1,
        expiresInDays: o.days ? parseInt(o.days, 10) : null,
      });
      console.log('\n✅ Key mới được tạo:\n');
      console.log(`  Raw Key: ${res.rawKey}`);
      console.log(`  Preview: ...${res.keyPreview}`);
      console.log(`  Tool:    ${res.toolId}`);
      console.log(`  Max:     ${res.maxActivations} máy`);
      console.log(`  Expires: ${res.expiresAt ? new Date(res.expiresAt).toLocaleString() : 'Vĩnh viễn'}\n`);
    }
    else if (cmd === 'list') {
      const res = await get('/admin/keys');
      if (!res.data || !res.data.length) { console.log('📭 Chưa có key nào'); return; }
      console.log('\n📋 Danh sách keys:\n');
      console.log('Preview | Tool          | Customer        | Status  | Activations | Expires');
      console.log('────────┼───────────────┼─────────────────┼─────────┼─────────────┼──────────');
      res.data.forEach(k => {
        console.log(`...${k.key_preview.padEnd(4)} | ${(k.tool_id||'').padEnd(13)} | ${(k.customer_name||'—').padEnd(15)} | ${k.status.padEnd(7)} | ${k.activationCount}/${k.max_activations}         | ${k.expires_at ? new Date(k.expires_at).toLocaleDateString() : '∞'}`);
      });
      console.log('');
    }
    else if (cmd === 'stats') {
      const res = await get('/admin/stats');
      console.log('\n📊 Thống kê:\n');
      console.log(`  Tổng keys:       ${res.data.totalKeys}`);
      console.log(`  Active:          ${res.data.activeKeys}`);
      console.log(`  Revoked:         ${res.data.revokedKeys}`);
      console.log(`  Total Activations: ${res.data.totalActivations}`);
      console.log(`  Trong thùng rác: ${res.data.trashedKeys || 0}\n`);
    }
    else if (cmd === 'revoke') {
      const o = parseArgs();
      if (!o.key) throw new Error('Thiếu --key <RVHZ-...>');
      const res = await post('/admin/keys/revoke', { licenseKey: o.key });
      console.log(res.ok ? `✅ Đã thu hồi key ...${o.key.slice(-4)}` : '❗ Không thành công');
    }
    else if (cmd === 'unrevoke') {
      const o = parseArgs();
      if (!o.key) throw new Error('Thiếu --key <RVHZ-...>');
      const res = await post('/admin/keys/unrevoke', { licenseKey: o.key });
      console.log(res.ok ? `✅ Đã kích hoạt lại key ...${o.key.slice(-4)}` : '❗ Không thành công');
    }
    else if (cmd === 'reset-hwid') {
      const o = parseArgs();
      if (!o.key || !o.hwid) throw new Error('Cần cả --key và --hwid');
      const res = await post('/admin/keys/reset-hwid', { licenseKey: o.key, hwid: o.hwid });
      console.log(res.ok ? `✅ Đã reset HWID cho key ...${o.key.slice(-4)}` : '❗ Không thành công');
    }
    else if (cmd === 'trash') {
      const res = await get('/admin/keys/trash');
      if (!res.data || !res.data.length) { console.log('🗑 Thùng rác trống'); return; }
      console.log('\n🗑 Thùng rác:\n');
      console.log('Preview | Tool          | Deleted At');
      console.log('────────┼───────────────┼────────────────────');
      res.data.forEach(k => {
        console.log(`...${k.key_preview.padEnd(4)} | ${(k.tool_id||'').padEnd(13)} | ${new Date(k.deleted_at).toLocaleString()}`);
      });
      console.log('');
    }
    else {
      console.log(`❗ Command "${cmd}" không hợp lệ. Chạy "node admin-cli.cjs help" để xem hướng dẫn.`);
    }
  } catch (e) {
    console.error(`❌ Lỗi: ${e.message}`);
    process.exit(1);
  }
}

main();
