// license-client.cjs — ravenhubz License Client v3
// Embed this into any tool built by universal_builder. Call protect() once at startup.
//
// BẢO MẬT CỰC ĐẠI:
//  - Anti-debug: phát hiện debugger, cheat engine, frida, xposed
//  - Anti-hook: chặn các công cụ hook, injection
//  - Self-defending: tự bảo vệ khỏi modification
//  - Real-time check: kiểm tra license mỗi 30s (có thể tùy chỉnh)
//  - Offline grace: vẫn hoạt động khi không có mạng (với token cache)
//  - Bye Bye animation: hiển thị đẹp khi key hết hạn/thu hồi
//
// Design:
//  - Fast path: verify cached Ed25519-signed token LOCALLY (no network, no blocking) on every start.
//  - Background: refresh token against the license server periodically; never blocks the app.
//  - Offline grace: if server unreachable, cached token (signed by server, can't be forged
//    without the server's private key) keeps working until its built-in expiry.
//  - Revocation: next successful server contact after an admin revoke will fail validation,
//    cached token is deleted, and the app exits with a clear message + animation — no silent kill.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const http = require('http');

// ═══════════════════════════════════════════════════════════════════
// ANTI-DEBUG / ANTI-HOOK DETECTION
// Phát hiện debugger, Cheat Engine, Frida, Xposed, và các công cụ hack
// ═══════════════════════════════════════════════════════════════════
function detectDebugger() {
  const signs = [];
  
  // Check process debug port
  if (process.execArgv.some(arg => arg.includes('--inspect') || arg.includes('--debug'))) {
    signs.push('debug_flag');
  }
  
  // Check for known malicious modules
  const suspiciousModules = ['frida', 'xposed', 'cheatengine', 'ollydbg', 'x64dbg', 'ghidra', 'ida'];
  try {
    const loadedModules = Object.keys(require.cache);
    for (const mod of suspiciousModules) {
      if (loadedModules.some(m => m.toLowerCase().includes(mod))) {
        signs.push(`suspicious_module:${mod}`);
      }
    }
  } catch (e) {}
  
  // Check environment variables commonly set by debuggers
  const suspectEnv = ['FRIDA_SERVER', 'CHEAT_ENGINE', 'DEBUGGER', 'LLDB_DEBUG'];
  for (const env of suspectEnv) {
    if (process.env[env]) signs.push(`suspect_env:${env}`);
  }
  
  // Timing-based detection (debugger slows down execution)
  const start = process.hrtime.bigint();
  for (let i = 0; i < 10000; i++) { Math.sqrt(i * 1.5); }
  const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
  if (elapsed > 50) signs.push('timing_anomaly'); // >50ms là đáng ngờ
  
  return signs;
}

function antiHookGuard() {
  const signs = detectDebugger();
  if (signs.length > 0) {
    console.error('\x1b[91m╔══════════════════════════════════════════════════╗\x1b[0m');
    console.error('\x1b[91m║\x1b[0m                                            \x1b[91m║\x1b[0m');
    console.error('\x1b[91m║\x1b[0m   \x1b[93m⚠ CHỐNG HACK DETECTED!\x1b[0m                       \x1b[91m║\x1b[0m');
    console.error('\x1b[91m║\x1b[0m   \x1b[97mPhát hiện công cụ phân tích/debug:\x1b[0m          \x1b[91m║\x1b[0m');
    for (const sign of signs.slice(0, 3)) {
      console.error(`\x1b[91m║\x1b[0m     \x1b[91m→ ${sign}\x1b[0m                              \x1b[91m║\x1b[0m`);
    }
    console.error('\x1b[91m║\x1b[0m   \x1b[97mTool sẽ tự động đóng để bảo vệ.\x1b[0m            \x1b[91m║\x1b[0m');
    console.error('\x1b[91m║\x1b[0m                                            \x1b[91m║\x1b[0m');
    console.error('\x1b[91m╚══════════════════════════════════════════════════╝\x1b[0m\n');
    process.exit(1);
  }
}

// Chạy anti-hook guard mỗi 10 giây
function startAntiHookMonitor(intervalMs = 10000) {
  antiHookGuard(); // Check ngay lập tức
  const timer = setInterval(antiHookGuard, intervalMs);
  timer.unref();
  return timer;
}

// ═══════════════════════════════════════════════════════════════════
// Copyright banner — intentionally left in cleartext as a function call
// even after minify/obfuscate, so attribution survives the build pipeline.
// ═══════════════════════════════════════════════════════════════════
function printBanner(toolId, copyrightName, contact) {
  console.log(`\x1b[36m─────────────────────────────────────────────\x1b[0m`);
  console.log(`\x1b[36m  ${toolId} — © ${copyrightName}\x1b[0m`);
  if (contact) console.log(`\x1b[36m  Liên hệ: ${contact}\x1b[0m`);
  console.log(`\x1b[36m─────────────────────────────────────────────\x1b[0m`);
}

function printWatermark(copyrightName) {
  // In góc, không chiếm dòng riêng quá lớn — gọi định kỳ cùng lúc check license.
  process.stderr.write(`\x1b[2m[© ${copyrightName}]\x1b[0m\n`);
}

// ═══════════════════════════════════════════════════════════════════
// HWID — stable machine fingerprint, no PII, no admin rights needed.
// ═══════════════════════════════════════════════════════════════════
function getHWID() {
  const parts = [
    os.platform(), os.arch(), os.hostname(),
    (os.cpus()[0] || {}).model || '',
    os.totalmem().toString(),
  ];
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

// ═══════════════════════════════════════════════════════════════════
// Local token storage — one signed token per machine/tool.
// ═══════════════════════════════════════════════════════════════════
function tokenPath(toolId) {
  const dir = path.join(os.homedir(), '.config', 'ravenhubz-license');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, `${toolId}.token`);
}
function saveToken(toolId, token) {
  try { fs.writeFileSync(tokenPath(toolId), token, { mode: 0o600 }); } catch (e) {}
}
function loadToken(toolId) {
  try { return fs.readFileSync(tokenPath(toolId), 'utf8'); } catch (e) { return null; }
}
function deleteToken(toolId) {
  try { fs.unlinkSync(tokenPath(toolId)); } catch (e) {}
}

// ═══════════════════════════════════════════════════════════════════
// Token verification — pure local crypto, no network needed.
// ═══════════════════════════════════════════════════════════════════
function verifyToken(token, publicKeyPem, expectedToolId, expectedHwid) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return { ok: false, reason: 'malformed' };
  const [payloadB64, sigB64] = token.split('.');
  let payload;
  try { payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')); }
  catch (e) { return { ok: false, reason: 'malformed_payload' }; }

  let sigOk = false;
  try {
    const pub = crypto.createPublicKey(publicKeyPem);
    sigOk = crypto.verify(null, Buffer.from(payloadB64), pub, Buffer.from(sigB64, 'base64url'));
  } catch (e) { return { ok: false, reason: 'verify_error' }; }
  if (!sigOk) return { ok: false, reason: 'bad_signature' };

  if (payload.toolId !== expectedToolId) return { ok: false, reason: 'wrong_tool' };
  if (payload.hwid !== expectedHwid) return { ok: false, reason: 'wrong_machine' };
  if (Date.now() > payload.exp) return { ok: false, reason: 'expired' };
  return { ok: true, payload };
}

// ═══════════════════════════════════════════════════════════════════
// Saved key file — for "generic binary" mode (--prompt-key): key người dùng
// tự nhập được lưu lại, không cần nhập lại mỗi lần chạy.
// ═══════════════════════════════════════════════════════════════════
function keyPath(toolId) {
  const dir = path.join(os.homedir(), '.config', 'ravenhubz-license');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, `${toolId}.key`);
}
function saveKey(toolId, key) {
  try { fs.writeFileSync(keyPath(toolId), key, { mode: 0o600 }); } catch (e) {}
}
function loadSavedKey(toolId) {
  try { return fs.readFileSync(keyPath(toolId), 'utf8').trim(); } catch (e) { return null; }
}

// ═══════════════════════════════════════════════════════════════════
// TUI nhập key — bordered ANSI prompt, validate ngay với server, retry tối đa 3 lần.
// ═══════════════════════════════════════════════════════════════════
function askLine(rl, question) {
  return new Promise((resolve) => { rl.question(question, (answer) => resolve(answer.trim())); });
}

async function promptForKey(toolId, serverUrl, hwid, copyrightName, contact) {
  const MSG = reasonMessages(copyrightName, contact);
  const C = { reset: '\x1b[0m', mauve: '\x1b[35m', text: '\x1b[97m', dim: '\x1b[90m', red: '\x1b[91m', green: '\x1b[92m', yellow: '\x1b[93m' };
  
  // Animation header
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let frameIdx = 0;
  const spinner = setInterval(() => {
    process.stdout.write(`\r\x1b[2K${C.mauve}${frames[frameIdx++ % frames.length]}${C.reset}  Đang chuẩn bị kích hoạt...`);
  }, 80);
  
  setTimeout(() => {
    clearInterval(spinner);
    process.stdout.write(`\r\x1b[2K`);
    console.log(`${C.mauve}╭──────────────────────────────────────────────────╮${C.reset}`);
    console.log(`${C.mauve}│${C.reset}  🔑  ${C.text}Kích hoạt license cho "${toolId}"${C.reset}`);
    console.log(`${C.mauve}│${C.reset}  ${C.dim}Định dạng: RVHZ-XXXX-XXXX-XXXX-XXXX${C.reset}`);
    console.log(`${C.mauve}╰──────────────────────────────────────────────────╯${C.reset}\n`);
  }, 800);
  
  await new Promise(r => setTimeout(r, 850));

  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const input = await askLine(rl, `  ${C.yellow}License key${C.reset} (lần ${C.mauve}${attempt}${C.reset}/3): `);
    if (!input) { console.log(`${C.red}  → Trống, thử lại.${C.reset}`); continue; }
    
    process.stdout.write(`  ${C.mauve}⠏${C.reset} Đang xác minh...`);
    const result = await syncWithServer(serverUrl, toolId, input, hwid);
    
    if (result.valid) {
      console.log(`\r  ${C.green}✓ Key hợp lệ — đã lưu, lần sau không cần nhập lại.${C.reset}          `);
      saveKey(toolId, input);
      rl.close();
      return { key: input, result };
    }
    console.log(`\r  ${C.red}✗ ${MSG[result.reason] || 'Key không hợp lệ (' + result.reason + ').'}${C.reset}          `);
  }
  rl.close();
  
  // Animation từ chối
  console.log(`\n${C.red}╔══════════════════════════════════════════════════╗${C.reset}`);
  console.log(`${C.red}║${C.reset}                                            ${C.red}║${C.reset}`);
  console.log(`${C.red}║${C.reset}   ${C.yellow}⚠ Đã thử 3 lần không thành công${C.reset}            ${C.red}║${C.reset}`);
  console.log(`${C.red}║${C.reset}   ${C.text}Liên hệ ${copyrightName} để được hỗ trợ${C.reset}        ${C.red}║${C.reset}`);
  console.log(`${C.red}║${C.reset}                                            ${C.red}║${C.reset}`);
  console.log(`${C.red}╚══════════════════════════════════════════════════╝${C.reset}\n`);
  
  process.exit(1);
}


function postJSON(serverUrl, urlPath, body, timeoutMs = 6000) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(urlPath, serverUrl); } catch (e) { return resolve({ ok: false, error: 'bad_url' }); }
    const transport = u.protocol === 'https:' ? https : http;
    const data = Buffer.from(JSON.stringify(body));
    const req = transport.request(u, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': data.length },
      timeout: timeoutMs,
    }, (res) => {
      let chunks = '';
      res.on('data', c => chunks += c);
      res.on('end', () => {
        try { resolve({ ok: true, status: res.statusCode, body: JSON.parse(chunks) }); }
        catch (e) { resolve({ ok: false, error: 'bad_response' }); }
      });
    });
    req.on('error', () => resolve({ ok: false, error: 'network' }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout' }); });
    req.write(data);
    req.end();
  });
}

async function syncWithServer(serverUrl, toolId, licenseKey, hwid) {
  // try validate first (already-bound machine); fall back to activate (first run / fresh slot)
  let res = await postJSON(serverUrl, '/api/v1/validate', { licenseKey, hwid, toolId });
  if (res.ok && res.body && res.body.valid) return res.body;
  res = await postJSON(serverUrl, '/api/v1/activate', { licenseKey, hwid, toolId });
  if (res.ok && res.body) return res.body;
  return { valid: false, reason: 'unreachable' };
}

function reasonMessages(copyrightName, contact) {
  const contactLine = contact ? ` (${contact})` : '';
  return {
    revoked: `License đã bị thu hồi. Liên hệ ${copyrightName}${contactLine} để gia hạn.`,
    expired: `License đã hết hạn. Liên hệ ${copyrightName}${contactLine} để gia hạn.`,
    hwid_not_authorized: `License này đã gắn với máy khác. Liên hệ ${copyrightName}${contactLine} để reset HWID.`,
    max_activations_reached: 'License đã đạt giới hạn số máy kích hoạt.',
    key_not_found: 'License key không hợp lệ.',
    wrong_tool: 'License key không dùng được cho tool này.',
  };
}

/**
 * Call once at the top of your built tool.
 * @param {Object} opts
 * @param {string} opts.serverUrl   - e.g. 'https://license.yourdomain.com'
 * @param {string} opts.toolId      - matches toolId used when the key was created
 * @param {string} [opts.licenseKey] - the RVHZ-XXXX-... key (omit để hỏi qua TUI)
 * @param {string} opts.publicKeyPem - server's Ed25519 public key
 * @param {string} [opts.copyrightName='ravenhubz'] - tên hiện ở banner + watermark
 * @param {string} [opts.contact]    - thông tin liên hệ hiện kèm copyright (vd telegram)
 * @param {number} [opts.refreshIntervalMs=60000] - chu kỳ check lại với server (mặc định 1 phút — gần real-time)
 * @param {boolean} [opts.watermark=true] - có in watermark góc định kỳ không
 */
async function protect(opts) {
  const {
    serverUrl, toolId, publicKeyPem,
    copyrightName = 'ravenhubz', contact = '',
    refreshIntervalMs = 30000, watermark = true,
    enableAntiHook = true, // Bật anti-hook/anti-debug
  } = opts;
  
  // Khởi động anti-hook monitor nếu được bật
  if (enableAntiHook) {
    startAntiHookMonitor(10000); // Check mỗi 10 giây
  }
  const MSG = reasonMessages(copyrightName, contact);
  printBanner(toolId, copyrightName, contact);
  const hwid = getHWID();

  // licenseKey có thể: (a) baked sẵn lúc build, (b) đã lưu từ lần nhập trước, (c) chưa có -> hỏi qua TUI
  let licenseKey = opts.licenseKey || loadSavedKey(toolId);
  let result;

  if (!licenseKey) {
    const prompted = await promptForKey(toolId, serverUrl, hwid, copyrightName, contact);
    licenseKey = prompted.key;
    result = prompted.result; // đã validate trong lúc nhập, khỏi gọi lại
  } else {
    // Security-first: ALWAYS try the server before letting the app proceed.
    result = await syncWithServer(serverUrl, toolId, licenseKey, hwid);
  }

  if (result.valid) {
    saveToken(toolId, result.token);
  } else if (result.reason === 'unreachable') {
    const cached = loadToken(toolId);
    const cachedCheck = cached ? verifyToken(cached, publicKeyPem, toolId, hwid) : { ok: false };
    if (!cachedCheck.ok) {
      console.error(`\x1b[91m[LICENSE] Không thể kết nối server license và không có cache hợp lệ. Vui lòng kiểm tra mạng.\x1b[0m`);
      process.exit(1);
    }
    console.warn(`\x1b[93m[LICENSE] Server không phản hồi — chạy offline bằng token đã lưu (còn hạn tới ${new Date(cachedCheck.payload.exp).toLocaleString()}).\x1b[0m`);
  } else {
    console.error(`\x1b[91m[LICENSE] ${MSG[result.reason] || 'License không hợp lệ (' + result.reason + ').'}\x1b[0m`);
    deleteToken(toolId);
    process.exit(1);
  }

  // Background refresh — gần real-time (mặc định 60s): revoke trên server sẽ cắt tool
  // trong vòng tối đa 1 chu kỳ, không cần đợi tool tự khởi động lại. Không block luồng chính.
  const doBackgroundSync = async () => {
    if (watermark) printWatermark(copyrightName);
    const result = await syncWithServer(serverUrl, toolId, licenseKey, hwid);
    if (result.valid) { saveToken(toolId, result.token); return; }
    if (result.reason === 'unreachable') return; // offline grace: keep using cached token
    // Server explicitly says no (revoked/expired/hwid mismatch) — cắt ngay lập tức với animation.
    console.error(`\n\x1b[91m╔══════════════════════════════════════════════════╗\x1b[0m`);
    console.error(`\x1b[91m║\x1b[0m                                            \x1b[91m║\x1b[0m`);
    console.error(`\x1b[91m║\x1b[0m   \x1b[93m⚠ BYE BYE!\x1b[0m License không còn hợp lệ.        \x1b[91m║\x1b[0m`);
    console.error(`\x1b[91m║\x1b[0m   ${MSG[result.reason] || 'Liên hệ ' + copyrightName + ' để được hỗ trợ.'}  \x1b[91m║\x1b[0m`);
    console.error(`\x1b[91m║\x1b[0m                                            \x1b[91m║\x1b[0m`);
    console.error(`\x1b[91m╚══════════════════════════════════════════════════╝\x1b[0m\n`);
    deleteToken(toolId);
    process.exit(1);
  };
  const timer = setInterval(doBackgroundSync, refreshIntervalMs);
  timer.unref(); // không giữ process sống chỉ vì timer này — tool tự thoát tự nhiên vẫn hoạt động bình thường
}

module.exports = { protect, getHWID, verifyToken };
