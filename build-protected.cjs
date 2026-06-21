#!/usr/bin/env node
// build-protected.cjs — Đóng gói tool Node.js: nhúng license check + minify + obfuscate + xuất binary.
//
// KHÔNG có: anti-debug, anti-hook, kill-switch tùy ý. Chỉ có license check gắn với
// 1 license key cụ thể (qua license-server) + obfuscation cấu trúc code (đổi tên biến,
// string array, control-flow flattening) để bảo vệ source — không có phần "tự vệ"
// (self-defending/debug-protection) vì các flag đó nhắm tới việc né debugger/phân tích.
//
// Dùng:
//   node build-protected.cjs --input mytool.cjs --output mytool \
//     --server https://your-app.onrender.com --tool m2_tool --key RVHZ-XXXX-XXXX-XXXX-XXXX \
//     [--minify] [--obfuscate low|medium|high] [--pkg linux,win,macos] [--outdir ./dist]
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) { out[key] = true; }
      else { out[key] = next; i++; }
    }
  }
  return out;
}

function fail(msg) {
  console.error(`❌ ${msg}`);
  process.exit(1);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const required = ['input', 'output', 'server', 'tool'];
  for (const r of required) {
    if (!args[r]) fail(`Thiếu --${r}. Xem usage: node build-protected.cjs --help`);
  }
  if (!args.key && !args['prompt-key']) {
    fail(`Cần --key <RVHZ-...> (bake sẵn 1 key cho 1 khách) HOẶC --prompt-key (binary generic, khách tự nhập key qua TUI).`);
  }
  if (args.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 14).join('\n'));
    return;
  }

  const inputPath = path.resolve(args.input);
  if (!fs.existsSync(inputPath)) fail(`Không tìm thấy file input: ${inputPath}`);

  const outDir = path.resolve(args.outdir || './dist');
  fs.mkdirSync(outDir, { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvhz_build_'));
  console.log(`📁 Temp: ${tmpDir}`);

  // ── 1. Lấy public key từ license server (1 lần, tự động) ──
  console.log('🔑 Lấy public key từ license server...');
  let publicKeyPem;
  try {
    const res = await fetch(new URL('/api/v1/public-key', args.server));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    publicKeyPem = await res.text();
    if (!publicKeyPem.includes('BEGIN PUBLIC KEY')) throw new Error('Response không phải PEM hợp lệ');
  } catch (e) {
    fail(`Không lấy được public key từ ${args.server}/api/v1/public-key — ${e.message}`);
  }
  console.log('✅ Public key OK');

  // ── 2. Nhúng license-client.cjs + lệnh protect() vào trước source gốc ──
  const licenseClientPath = path.join(__dirname, '..', 'client', 'license-client.cjs');
  if (!fs.existsSync(licenseClientPath)) fail(`Không tìm thấy license-client.cjs tại ${licenseClientPath}`);
  let licenseClientSrc = fs.readFileSync(licenseClientPath, 'utf8');
  // Bỏ dòng module.exports cuối — ta gọi protect() trực tiếp trong IIFE, không cần export ra ngoài.
  licenseClientSrc = licenseClientSrc.replace(/module\.exports\s*=\s*\{[^}]*\};?\s*$/, '');

  let originalSrc = fs.readFileSync(inputPath, 'utf8');
  // Bỏ shebang trùng nếu source gốc cũng có #!/usr/bin/env node
  originalSrc = originalSrc.replace(/^#!.*\n/, '');

  const combined = `#!/usr/bin/env node
'use strict';
// ═══════════════ ravenhubz license protection (auto-injected, không sửa tay) ═══════════════
const __rvhzLicense = (() => {
${licenseClientSrc}
  return { protect };
})();

(async () => {
  await __rvhzLicense.protect({
    serverUrl: ${JSON.stringify(args.server)},
    toolId: ${JSON.stringify(args.tool)},
    ${args.key ? `licenseKey: ${JSON.stringify(args.key)},` : '// licenseKey: không bake sẵn — TUI sẽ hỏi người dùng (chế độ --prompt-key)'}
    publicKeyPem: ${JSON.stringify(publicKeyPem)},
  });
  // ═══════════════ source gốc của bạn bắt đầu từ đây ═══════════════
${originalSrc}
})().catch(err => { console.error('💥', err && err.message || err); process.exit(1); });
`;

  const protectedPath = path.join(tmpDir, 'protected.cjs');
  fs.writeFileSync(protectedPath, combined);
  console.log(`✅ Đã nhúng license check vào: ${path.basename(protectedPath)}`);

  let currentFile = protectedPath;

  // ── 3. Minify (tùy chọn) ──
  if (args.minify) {
    console.log('📦 Minifying (esbuild)...');
    const minPath = path.join(tmpDir, 'minified.cjs');
    const esbuildBin = path.join(__dirname, 'node_modules', '.bin', 'esbuild');
    execFileSync(esbuildBin, [currentFile, '--outfile=' + minPath, '--minify', '--platform=node', '--target=node18'], { stdio: 'inherit' });
    currentFile = minPath;
    console.log('✅ Minified');
  }

  // ── 4. Obfuscate (tùy chọn) — CHỈ cấu trúc code, KHÔNG anti-debug/self-defending ──
  if (args.obfuscate) {
    const level = String(args.obfuscate).toLowerCase();
    const presets = {
      low:    ['--compact', 'true', '--identifier-names-generator', 'hexadecimal'],
      medium: ['--compact', 'true', '--identifier-names-generator', 'hexadecimal',
               '--control-flow-flattening', 'true', '--control-flow-flattening-threshold', '0.5',
               '--string-array', 'true', '--string-array-threshold', '0.7',
               '--string-array-encoding', 'base64'],
      high:   ['--compact', 'true', '--identifier-names-generator', 'hexadecimal',
               '--control-flow-flattening', 'true', '--control-flow-flattening-threshold', '0.8',
               '--string-array', 'true', '--string-array-threshold', '1',
               '--string-array-encoding', 'base64', '--string-array-rotate', 'true',
               '--dead-code-injection', 'true', '--dead-code-injection-threshold', '0.3'],
    };
    const flags = presets[level];
    if (!flags) fail(`--obfuscate phải là low|medium|high (đang là "${level}")`);
    console.log(`🔀 Obfuscating (${level})...`);
    const obfPath = path.join(tmpDir, 'obfuscated.cjs');
    const obfBin = path.join(__dirname, 'node_modules', '.bin', 'javascript-obfuscator');
    execFileSync(obfBin, [currentFile, '--output', obfPath, ...flags], { stdio: 'inherit' });
    currentFile = obfPath;
    console.log('✅ Obfuscated');
  }

  // ── 5. Copy bản .cjs cuối cùng ra outDir (luôn làm, kể cả khi không đóng binary) ──
  const finalCjsPath = path.join(outDir, args.output + '.cjs');
  fs.copyFileSync(currentFile, finalCjsPath);
  console.log(`✅ Saved: ${finalCjsPath}`);

  // ── 6. Đóng binary (tùy chọn) ──
  if (args.pkg) {
    const targetMap = { linux: 'node18-linux-x64', win: 'node18-win-x64', macos: 'node18-macos-x64' };
    const platforms = String(args.pkg).split(',').map(p => p.trim());
    const targets = [];
    for (const p of platforms) {
      if (!targetMap[p]) fail(`--pkg không hỗ trợ "${p}". Dùng: linux,win,macos`);
      targets.push(targetMap[p]);
    }
    console.log(`📦 Packaging binary (${platforms.join(', ')})...`);
    const pkgBin = path.join(__dirname, 'node_modules', '.bin', 'pkg');
    const pkgOutDir = path.join(outDir, 'binaries');
    fs.mkdirSync(pkgOutDir, { recursive: true });
    execFileSync(pkgBin, [
      currentFile, '--targets', targets.join(','), '--output', path.join(pkgOutDir, args.output),
    ], { stdio: 'inherit' });
    console.log(`✅ Binaries tại: ${pkgOutDir}`);
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('\n🎉 Done.');
}

main().catch(e => fail(e.message));
