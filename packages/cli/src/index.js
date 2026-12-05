#!/usr/bin/env node
/**
 * FOXFORGE CLI — `foxforge`
 * Basic nhưng chuyên nghiệp: login · status · keys · protect · build · doctor · tui
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const VERSION = '0.1.0 (FF1)';
const HOME = path.join(os.homedir(), '.foxforge');
const CREDS = path.join(HOME, 'creds.json');
const CONFIG = 'foxforge.json';

/* ── output ── */
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const dim = (s) => c('2', s), bold = (s) => c('1', s), green = (s) => c('32', s),
  red = (s) => c('31', s), yellow = (s) => c('33', s), peach = (s) => c('38;5;215', s);
const out = (...a) => console.log(...a);
const ok = (s) => out(green('  ✓'), s);
const bad = (s) => out(red('  ✗'), s);
const info = (s) => out(dim('  ·'), s);

function fail(msg, code = 1) { bad(msg); process.exit(code); }

/* ── creds / config ── */
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }
function writeJson(p, obj, mode = 0o600) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
  try { fs.chmodSync(p, mode); } catch { /* win */ }
}
const loadCreds = () => readJson(CREDS);
function saveCreds(c) { writeJson(CREDS, c); }
function loadProjectConfig() {
  const cfg = readJson(path.resolve(CONFIG));
  if (!cfg) fail(`no ${CONFIG} found — run: foxforge init`);
  return cfg;
}

/* ── api client ── */
async function api(method, urlPath, body, retry = true) {
  const creds = loadCreds();
  if (!creds) fail('not logged in — run: foxforge login');
  let res = await fetch(creds.server + urlPath, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creds.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && retry && creds.refresh) {
    const r = await fetch(creds.server + '/api/auth/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh: creds.refresh }),
    });
    if (r.ok) {
      const nd = await r.json();
      saveCreds({ ...creds, token: nd.token, refresh: nd.refresh });
      return api(method, urlPath, body, false);
    }
  }
  if (!res.ok) throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

function prompt(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      const onData = (char) => {
        switch (char) {
          case '\n': case '\r': case '\u0004':
            process.stdin.removeListener('data', onData);
            process.stdout.write('\n'); resolve(rl.line); rl.close(); break;
          case '\u0003': rl.close(); process.exit(130); break;
          default:
            if (char === '\u007f' || char === '\b') rl.line = rl.line.slice(0, -1);
            else rl.line += char;
            process.stdout.write('\r' + question + '•'.repeat(rl.line.length) + ' '.repeat(8));
            process.stdout.write('\r' + question + '•'.repeat(rl.line.length));
        }
      };
      process.stdout.write(question);
      process.stdin.on('data', onData);
      process.stdin.setRawMode(true);
    } else {
      rl.question(question, (a) => { rl.close(); resolve(a.trim()); });
    }
  });
}

/* ══ commands ══ */
async function cmdLogin(args) {
  const server = (args.find((a) => a.startsWith('--server=')) || '').split('=')[1]
    || args[args.indexOf('--server') + 1] || process.env.FOXFORGE_SERVER || 'http://127.0.0.1:8080';
  out(peach(bold('\n  FOXFORGE') + dim(`  login · ${VERSION}`)) + '\n');
  const username = (args.find((a) => a.startsWith('--user=')) || '').split('=')[1] || await prompt('  username: ');
  const password = (args.find((a) => a.startsWith('--pass=')) || '').split('=')[1] || await prompt('  password: ', { hidden: true });
  const totp = (args.find((a) => a.startsWith('--totp=')) || '').split('=')[1] || undefined;
  const r = await fetch(server + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, totp }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (d.error === 'TOTP_REQUIRED') {
      const t = await prompt('  totp code: ');
      const r2 = await fetch(server + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password, totp: t }),
      });
      const d2 = await r2.json().catch(() => ({}));
      if (!r2.ok) fail(`login failed: ${d2.error}`);
      saveCreds({ server, username, ...d2 });
      ok(`logged in as ${username} @ ${server}`);
      return;
    }
    fail(`login failed: ${d.error || r.status}`);
  }
  saveCreds({ server, username, ...d });
  ok(`logged in as ${bold(username)} @ ${server}`);
  if (d.totpPending) info(dim('2FA will be required next login'));
}

async function cmdLogout() {
  try { await api('POST', '/api/auth/logout'); } catch { /* offline ok */ }
  fs.rmSync(CREDS, { force: true });
  ok('logged out');
}

async function cmdStatus() {
  const creds = loadCreds();
  if (!creds) { info('not logged in — run: foxforge login'); process.exit(1); }
  const me = await api('GET', '/api/auth/me');
  out(`\n  ${peach('FOXFORGE')} ${dim('·')} ${bold(me.username)} ${dim('@')} ${creds.server}`);
  out(`  token: ${dim(me.iat ? 'valid' : '?')}${me.exp ? ` · exp ${new Date(me.exp).toLocaleString()}` : ''}\n`);
  try {
    const stats = await api('GET', '/api/stats');
    const rows = [
      ['apps', stats.apps], ['keys', stats.keys], ['active', stats.active],
      ['expired', stats.expired], ['revoked', stats.revoked], ['devices', stats.usedDevices],
      ['handshakes', stats.handshakes], ['validations', stats.validations],
    ];
    const line = rows.map(([k, v]) => `${dim(k)} ${bold(v ?? 0)}`).join('   ');
    out(`  ${line}\n`);
  } catch { /* stats optional */ }
}

async function cmdKeys(args) {
  const sub = args[0] || 'list';
  const flag = (name, def = undefined) => {
    const a = args.find((x) => x.startsWith(`--${name}=`)) || args[args.indexOf(`--${name}`) + 1];
    return a && !a.startsWith('--') ? a : def;
  };
  if (sub === 'gen' || sub === 'generate') {
    const slug = flag('app') || await prompt('  app slug: ');
    const created = await api('POST', '/api/keys/generate', {
      slug, expiry: flag('expiry', 'monthly'), maxDevices: Number(flag('devices', 1)),
      count: Number(flag('count', 1)),
    });
    ok(`generated ${created.created.length} key(s) for ${slug}:`);
    for (const k of created.created) out(`    ${green(k.key)}  ${dim(k.expiry)}  ${dim('devices:' + k.maxDevices)}`);
    return;
  }
  if (sub === 'revoke' || sub === 'status' || sub === 'reset') {
    const id = args[1] || flag('id') || await prompt('  key id: ');
    const endpoint = sub === 'revoke' ? 'status' : sub === 'reset' ? 'reset-hwid' : null;
    if (sub === 'status') {
      const list = await api('GET', '/api/keys?limit=1000');
      const k = list.keys.find((x) => x.id === id || x.key?.includes(id));
      if (!k) fail('key not found');
      out(JSON.stringify(k, null, 2));
      return;
    }
    const r = await api('PUT', `/api/keys/${id}/${endpoint}`, sub === 'revoke' ? { status: 'revoked' } : undefined);
    ok(`${sub}: ${JSON.stringify(r)}`);
    return;
  }
  // list
  const slug = flag('app');
  const list = await api('GET', `/api/keys?limit=${flag('limit', 50)}${slug ? `&slug=${slug}` : ''}`);
  out(`\n  ${bold('KEYS')} ${dim(`(${list.total} total)`)}\n`);
  out(`  ${dim('ID'.padEnd(8))} ${dim('KEY'.padEnd(30))} ${dim('APP'.padEnd(14))} ${dim('EXPIRY'.padEnd(18))} ${dim('DEV')} ${dim('STATUS')}`);
  for (const k of list.keys.slice(0, 50)) {
    const st = k.status === 'active' ? green('active') : k.status === 'revoked' ? red('revoked') : yellow(k.status);
    out(`  ${dim(k.id.slice(0, 8))}  ${(k.key || '—').padEnd(30)} ${(k.appSlug || '').padEnd(14)} ${String(k.expiryAt ? new Date(k.expiryAt).toLocaleDateString() : '—').padEnd(18)} ${String(k.usedDevices || 0) + '/' + (k.maxDevices ?? '?')}  ${st}`);
  }
  out('');
}

async function cmdProtect(args) {
  const projectConfig = fs.existsSync(CONFIG) ? readJson(CONFIG) : null;
  const flag = (name, def = undefined) => {
    const a = args.find((x) => x.startsWith(`--${name}=`));
    return a ? a.split('=').slice(1).join('=') : def;
  };
  const entry = flag('entry') || projectConfig?.entry || args.filter((a) => !a.startsWith('--'))[0];
  if (!entry) fail('usage: foxforge protect <entry.js> [--entry=x] [--out=dist] [--profile=lite|standard|extreme]');
  const outDir = flag('out') || projectConfig?.out || 'dist';
  const profile = flag('profile') || projectConfig?.profile || 'lite';
  const slug = flag('app') || projectConfig?.app;
  if (!slug) fail(`missing app slug — pass --app=<slug> or set "app" in ${CONFIG}`);

  info(`fetching bundle config for ${bold(slug)} …`);
  const bc = await api('GET', `/api/apps/${slug}/bundle-config`);
  const server = loadCreds().server;
  info(`building ${bold(entry)} → ${outDir}/ ${dim(`profile:${profile}`)}`);

  // ── Go: local build via go engine (license gate in init()) ──
  if (entry.endsWith('.go')) {
    const { protect: protectGo } = await import(
      new URL('../../engines/go/src/index.js', import.meta.url).pathname
    );
    const t0 = Date.now();
    const r = await protectGo({
      entry, out: outDir, profile,
      licenseConfig: { ...bc, apiBase: server },
    });
    ok(`protected in ${Date.now() - t0}ms ${dim(`profile:${r.profile} · ${r.toolchain}`)}`);
    out(dim(`  files: ${r.files.join(', ')}`));
    out(`\n  ${dim('run:')} ${r.out} ${dim('· requires FOXFORGE_LICENSE_KEY')}\n`);
    return;
  }

  // ── Rust: local build via rust engine (gate before user main) ──
  if (entry.endsWith('.rs')) {
    const { protect: protectRust } = await import(
      new URL('../../engines/rust/src/index.js', import.meta.url).pathname
    );
    const t0 = Date.now();
    const r = await protectRust({
      entry, out: outDir, profile,
      licenseConfig: { ...bc, apiBase: server },
    });
    ok(`protected in ${Date.now() - t0}ms ${dim(`profile:${r.profile} · ${r.toolchain}`)}`);
    out(dim(`  files: ${Array.isArray(r.files) ? r.files.join(', ') : r.files}`));
    out(`\n  ${dim('run:')} ${r.out} ${dim('· requires FOXFORGE_LICENSE_KEY')}\n`);
    return;
  }

  // ── Lua/Luau: local build via lua engine (parser + VM + envelope) ──
  if (/\.(lua|luau)$/i.test(entry)) {
    const luaProfile = profile === 'extreme' ? 'max' : profile === 'lite' ? 'standard' : (profile === 'max' ? 'max' : 'standard');
    const { protect: protectLua } = await import(
      new URL('../../engines/lua/src/protect.js', import.meta.url).pathname
    );
    const src = fs.readFileSync(entry, 'utf8');
    const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
    const buildId = Math.random().toString(36).slice(2, 10);
    const t0 = Date.now();
    const r = protectLua(src, { seed, buildId, profile: luaProfile });
    fs.mkdirSync(outDir, { recursive: true });
    const base = path.basename(entry).replace(/\.(lua|luau)$/i, '');
    const outFile = path.join(outDir, `${base}.lua`);
    fs.writeFileSync(outFile, r.code);
    ok(`protected in ${Date.now() - t0}ms ${dim(`profile:${r.profile} · build ${r.buildId}`)}`);
    out(dim(`  strings:${r.stats.strings} consts:${r.stats.consts} vm:${r.stats.vmFunctions}fn/${r.stats.vmInstructions}ins renamed:${r.stats.renamed}`));
    out(`\n  ${dim('run:')} lua ${outFile} ${dim('· requires FOXFORGE_LICENSE_KEY for licensed builds')}\n`);
    return;
  }

  const { protect } = await import(
    new URL('../../engines/node/src/index.js', import.meta.url).pathname
  );
  const report = await protect({
    entry, out: outDir, profile,
    licenseConfig: { ...bc, apiBase: server },
  });
  ok(`protected in ${report.ms}ms ${dim(`profile:${report.profile}`)}`);
  out(dim(`  files: ${Object.values(report.files).join(', ')}  ·  jsc ${report.bytes.jsc}B → loader ${report.bytes.loader}B`));
  out(`\n  ${dim('run:')} node ${path.join(outDir, 'loader.js')} ${dim('· requires FOXFORGE_LICENSE_KEY')}\n`);
}

async function cmdBuild(args) {
  return cmdProtect(args); // build = protect using project config
}

async function cmdInit() {
  if (fs.existsSync(CONFIG)) fail(`${CONFIG} already exists`);
  const entry = await prompt('  entry file [src/index.js]: ') || 'src/index.js';
  const app = await prompt('  app slug: ');
  const outDir = await prompt('  output dir [dist]: ') || 'dist';
  const profile = await prompt('  profile lite/standard/extreme [lite]: ') || 'lite';
  writeJson(path.resolve(CONFIG), { entry, app, out: outDir, profile }, 0o644);
  ok(`${CONFIG} created`);
}

async function cmdDoctor() {
  out(`\n  ${peach(bold('FOXFORGE DOCTOR'))} ${dim(VERSION)}\n`);
  // node
  const major = Number(process.versions.node.split('.')[0]);
  (major >= 20 ? ok : bad)(`node ${process.versions.node} ${major >= 20 ? '(≥20 ✓)' : '(need ≥20)'}`);
  // deps
  const root = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
  for (const dep of ['esbuild', 'javascript-obfuscator', 'bytenode', 'better-sqlite3']) {
    const exists = fs.existsSync(path.join(root, 'node_modules', dep));
    exists ? ok(`dep ${dep}`) : bad(`dep ${dep} missing — npm install`);
  }
  // creds
  loadCreds() ? ok(`creds ${dim(CREDS)}`) : bad('not logged in (foxforge login)');
  // server
  try {
    const creds = loadCreds();
    if (creds) {
      const r = await fetch(creds.server + '/api/health', { signal: AbortSignal.timeout(3000) });
      r.ok ? ok(`server reachable ${creds.server}`) : bad(`server ${creds.server} → ${r.status}`);
    }
  } catch (e) { bad(`server unreachable: ${e.cause?.code || e.message}`); }
  // writable home
  try { fs.mkdirSync(HOME, { recursive: true }); ok(`home writable ${dim(HOME)}`); }
  catch { bad(`home not writable ${HOME}`); }
  out('');
}

/* ══ TUI ══ */
const TUI = {
  screen: 'menu',
  cursor: 0,
  items: ['Dashboard', 'Keys', 'Apps', 'Audit log', 'Doctor', 'Logout', 'Quit'],
  data: null,
  message: '',
};

function ansi(s) { return process.env.NO_COLOR ? '' : s; }
function tuiRender() {
  const w = process.stdout.columns || 80, h = process.stdout.rows || 24;
  const bar = (title) => {
    const left = ansi('\x1b[38;5;215m') + ' FOXFORGE ' + ansi('\x1b[0m') + ansi('\x1b[2m') + ` ${title} ` + ansi('\x1b[0m');
    const right = ansi('\x1b[2m') + `FF1 · ${new Date().toLocaleTimeString()} ` + ansi('\x1b[0m');
    return left + ' '.repeat(Math.max(1, w - visibleLen(left) - visibleLen(right))) + right;
  };
  const visibleLen = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').length;
  let body = '';
  if (TUI.screen === 'menu') {
    body = '\n  ' + ansi('\x1b[1m') + 'Main menu' + ansi('\x1b[0m') + '\n\n';
    TUI.items.forEach((it, i) => {
      const cur = i === TUI.cursor;
      body += '   ' + (cur ? ansi('\x1b[38;5;215m') + '▸ ' + ansi('\x1b[0m') + ansi('\x1b[1m') : '  ') + it + ansi('\x1b[0m') + '\n';
    });
  } else if (TUI.screen === 'dashboard') {
    const d = TUI.data;
    body = '\n  ' + ansi('\x1b[1m') + 'Dashboard' + ansi('\x1b[0m') + '\n\n';
    if (d?.stats) {
      const s = d.stats;
      body += `   apps          ${ansi('\x1b[1m')}${s.apps}${ansi('\x1b[0m')}\n`;
      body += `   keys          ${ansi('\x1b[1m')}${s.keys}${ansi('\x1b[0m')}  ${ansi('\x1b[32m')}active ${s.active}${ansi('\x1b[0m')}  ${ansi('\x1b[33m')}exp ${s.expired}${ansi('\x1b[0m')}  ${ansi('\x1b[31m')}rev ${s.revoked}${ansi('\x1b[0m')}\n`;
      body += `   devices       ${s.usedDevices}\n`;
      body += `   handshakes    ${s.handshakes}\n`;
      body += `   validations   ${s.validations}\n`;
      body += `   failed auth   ${s.failedLogins}\n`;
      body += `   ratelimited   ${s.rateLimited}\n`;
    } else body += '   (no data)\n';
    body += '\n   ' + ansi('\x1b[2m') + (d?.me ? `${d.me.username} @ ${loadCreds()?.server || ''}` : '') + ansi('\x1b[0m') + '\n';
  } else if (TUI.screen === 'keys') {
    body = '\n  ' + ansi('\x1b[1m') + 'Keys' + ansi('\x1b[0m') + '\n\n';
    const keys = TUI.data?.keys || [];
    if (!keys.length) body += '   (no keys — generate in panel or via CLI)\n';
    keys.slice(0, h - 10).forEach((k) => {
      const st = k.status === 'active' ? '\x1b[32m' : k.status === 'revoked' ? '\x1b[31m' : '\x1b[33m';
      body += `   ${ansi('\x1b[2m')}${(k.id || '').slice(0, 8)}${ansi('\x1b[0m')}  ${(k.key || '—').padEnd(30)} ${(k.appSlug || '').padEnd(12)} ${st}${k.status}${ansi('\x1b[0m')}\n`;
    });
    body += `   ${ansi('\x1b[2m')}total: ${TUI.data?.total ?? keys.length}${ansi('\x1b[0m')}\n`;
  } else if (TUI.screen === 'apps') {
    body = '\n  ' + ansi('\x1b[1m') + 'Apps' + ansi('\x1b[0m') + '\n\n';
    const apps = TUI.data?.apps || [];
    if (!apps.length) body += '   (no apps)\n';
    apps.forEach((a) => {
      body += `   ${ansi('\x1b[1m')}${a.name}${ansi('\x1b[0m')}  ${ansi('\x1b[2m')}${a.slug} · ${a.prefix} · max-devices ${a.maxDevices}${ansi('\x1b[0m')}\n`;
    });
  } else if (TUI.screen === 'audit') {
    body = '\n  ' + ansi('\x1b[1m') + 'Audit log' + ansi('\x1b[0m') + '\n\n';
    const rows = TUI.data?.entries || [];
    if (!rows.length) body += '   (empty)\n';
    rows.slice(0, h - 10).forEach((e) => {
      body += `   ${ansi('\x1b[2m')}${e.created_at ? new Date(e.created_at).toLocaleTimeString() : ''}${ansi('\x1b[0m')}  ${(e.action || '').padEnd(22)} ${ansi('\x1b[2m')}${(e.actor || '')} ${JSON.stringify(e.details || {}).slice(0, 40)}${ansi('\x1b[0m')}\n`;
    });
    body += `   ${ansi('\x1b[2m')}integrity: ${TUI.data?.integrity ? 'VERIFIED ' + ansi('\x1b[32m') + '✓' + ansi('\x1b[0m') + ansi('\x1b[2m') : 'unknown'}${ansi('\x1b[0m')}\n`;
  } else if (TUI.screen === 'help') {
    body = '\n  ' + ansi('\x1b[1m') + 'Keys' + ansi('\x1b[0m') + '\n\n';
    body += '   ↑/↓ or j/k   navigate\n';
    body += '   enter        open\n';
    body += '   esc / h      back to menu\n';
    body += '   r            refresh\n';
    body += '   q            quit\n';
  }
  const footer = TUI.message
    ? '  ' + ansi('\x1b[33m') + TUI.message + ansi('\x1b[0m')
    : '  ' + ansi('\x1b[2m') + '↑/↓ move · enter select · h help · q quit' + ansi('\x1b[0m');
  process.stdout.write('\x1b[2J\x1b[H' + bar(TUI.screen) + body + '\n' + footer);
}

async function tuiLoadData(screen) {
  TUI.message = 'loading…'; tuiRender();
  try {
    if (screen === 'dashboard') TUI.data = { me: await api('GET', '/api/auth/me'), stats: await api('GET', '/api/stats') };
    if (screen === 'keys') TUI.data = await api('GET', '/api/keys?limit=50');
    if (screen === 'apps') TUI.data = await api('GET', '/api/apps');
    if (screen === 'audit') TUI.data = await api('GET', '/api/audit?limit=25');
    TUI.message = '';
  } catch (e) { TUI.message = `error: ${e.message}`; }
}

async function tuiSelect(i) {
  const it = TUI.items[i];
  if (it === 'Quit') return 'quit';
  if (it === 'Logout') { await cmdLogout(); return 'quit'; }
  if (it === 'Doctor') { TUI.screen = 'help'; return; }
  TUI.screen = it.toLowerCase();
  await tuiLoadData(TUI.screen);
}

async function cmdTui() {
  if (!process.stdout.isTTY || process.env.NO_COLOR) {
    // non-TTY fallback: plain dashboard
    await cmdStatus(); return;
  }
  if (!loadCreds()) fail('not logged in — run: foxforge login');
  process.stdout.write('\x1b[?1049h\x1b[?25l'); // alt screen, hide cursor
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');

  let running = true;
  const onKey = async (k) => {
    if (!running) return;
    if (k === 'q' || k === '\u0003') { running = false; return; }
    if (k === '\u001b') { // ESC / arrows
      if (TUI.screen !== 'menu' && TUI.screen !== 'help') { TUI.screen = 'menu'; TUI.message = ''; }
      else if (TUI.screen === 'help') TUI.screen = 'menu';
      tuiRender(); return;
    }
    if (k === 'h') { TUI.screen = 'help'; tuiRender(); return; }
    if (k === '\x1b[A' || k === 'k') TUI.cursor = Math.max(0, TUI.cursor - 1);
    else if (k === '\x1b[B' || k === 'j') TUI.cursor = Math.min(TUI.items.length - 1, TUI.cursor + 1);
    else if (k === '\r' || k === '\n') {
      const r = await tuiSelect(TUI.cursor);
      if (r === 'quit') { running = false; return; }
    } else if (k === 'r' && TUI.screen !== 'menu') await tuiLoadData(TUI.screen);
    if (running) tuiRender();
  };
  stdin.on('data', onKey);
  tuiRender();
  await new Promise((resolve) => {
    const iv = setInterval(() => { if (!running) { clearInterval(iv); resolve(); } }, 80);
  });
  stdin.off('data', onKey);
  stdin.setRawMode(false);
  process.stdout.write('\x1b[?25h\x1b[?1049l');
  out(dim('bye · forge on 🦊'));
}

/* ══ dispatch ══ */
const HELP = `
  ${peach(bold('FOXFORGE'))} ${dim(`cli ${VERSION}`)}

  ${bold('usage')}  foxforge <command> [options]

  ${bold('commands')}
    init                     create ${CONFIG} in current dir
    login                    authenticate (--server=, --user=, --pass=, --totp=)
    logout                   clear stored credentials
    status                   whoami + live stats
    keys [list|gen|revoke|   manage keys
         status|reset]
    protect <entry>          build protected artifact (--app= --out= --profile=)
    build                    protect using ${CONFIG}
    doctor                   diagnose environment
    tui                      interactive dashboard (↑↓ enter q)
    version | --version      print version
`;

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  try {
    if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return out(HELP);
    if (cmd === 'version' || cmd === '--version') return out(`foxforge ${VERSION}`);
    if (cmd === 'init') return await cmdInit();
    if (cmd === 'login') return await cmdLogin(args.slice(1));
    if (cmd === 'logout') return await cmdLogout();
    if (cmd === 'status') return await cmdStatus();
    if (cmd === 'keys') return await cmdKeys(args.slice(1));
    if (cmd === 'protect') return await cmdProtect(args.slice(1));
    if (cmd === 'build') return await cmdBuild(args.slice(1));
    if (cmd === 'doctor') return await cmdDoctor();
    if (cmd === 'tui') return await cmdTui();
    bad(`unknown command: ${cmd}`);
    out(HELP);
    process.exit(1);
  } catch (e) {
    fail(e.message);
  }
}

main();
