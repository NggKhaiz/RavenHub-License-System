/**
 * Phase4c — SDK examples ×4 are copy-paste runnable.
 *
 * node  → runs against a REAL server (exit0 VALID /1 not-licensed /2 usage)
 * lua   → runs under fengari with a Roblox-HttpService stub (flow + decode)
 * go    → `go run … --help` (skipped when toolchain absent; CI has Go)
 * rust  → `rustc … && --help` (skipped when toolchain absent; CI has Rust)
 *
 * Also enforces the CLI `--help` contract (contextual usage, no crash).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runLua } from '../../packages/engines/lua/src/runner.js';

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const has = (bin) => spawnSync('which', [bin], { encoding: 'utf8' }).status === 0;
const GO = has('go');
const RUSTC = has('rustc');

/** async spawn — spawnSync would block the event loop and starve our
 *  in-process test server (the example's fetch would hang forever). */
function run(exe, args, timeout = 20_000) {
  return new Promise((resolve) => {
    const p = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); }, timeout);
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (status, signal) => {
      clearTimeout(timer);
      resolve({ status: status ?? null, signal, stdout, stderr });
    });
  });
}

const ADMIN = { username: 'exadmin', password: 'Examp-Pass-77321!' };

describe('SDK examples (Node · Lua · Go · Rust)', () => {
  let tmp, server, base, slug = 'ex-app', key;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-ex-'));
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'x.db');
    process.env.RATE_LIMIT_AUTH = '200';
    process.env.RATE_LIMIT_IP = '500';
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    const ctx = await createApp(loadConfig({ withIdentity: true }));
    await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
    base = `http://127.0.0.1:${server.address().port}`;
    const H = { 'Content-Type': 'application/json', Origin: base };
    const tok = (await (await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST', headers: H, body: JSON.stringify(ADMIN),
    })).json()).token;
    await fetch(`${base}/api/apps`, {
      method: 'POST',
      headers: { ...H, Authorization: `Bearer ${tok}` },
      body: JSON.stringify({ name: 'Ex App', slug }),
    });
    const gen = await (await fetch(`${base}/api/keys/generate`, {
      method: 'POST',
      headers: { ...H, Authorization: `Bearer ${tok}` },
      body: JSON.stringify({ slug, expiry: 'lifetime' }),
    })).json();
    key = gen.created[0].key;
    assert.ok(key);
  });

  after(() => {
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_AUTH', 'RATE_LIMIT_IP']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('node example: --help, VALID (exit0), bad key (exit1), missing args (exit2)', async () => {
    const ex = path.join(ROOT, 'examples/node/license-check.mjs');

    const help = await run(process.execPath, [ex, '--help']);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /usage:/);

    const ok = await run(process.execPath, [ex, `--server=${base}`, `--slug=${slug}`, `--key=${key}`, `--hwid=${'dd'.repeat(32)}`]);
    assert.equal(ok.status, 0, `expected VALID, got ${ok.status}: ${ok.stdout}${ok.stderr}`);
    assert.match(ok.stdout, /VALID/);

    const bad = await run(process.execPath, [ex, `--server=${base}`, `--slug=${slug}`, '--key=FOX-0000000000000000-00000000', `--hwid=${'dd'.repeat(32)}`]);
    assert.equal(bad.status, 1, `expected not-licensed, got ${bad.status}: ${bad.stdout}${bad.stderr}`);
    assert.match(bad.stdout, /NOT LICENSED/);

    const usage = await run(process.execPath, [ex]);
    assert.equal(usage.status, 2, 'missing args must be exit2');
    assert.match(usage.stdout + usage.stderr, /usage|--server/);
  });

  test('lua example: runs with a Roblox HttpService stub → VALID', () => {
    const src = fs.readFileSync(path.join(ROOT, 'examples/lua/license-check.lua'), 'utf8');
    // fengari has no `game`/HttpService — stub exactly the surface the example uses
    const prelude = `
      local HttpService = {
        JSONEncode = function(_, t)
          local parts = {}
          for k, v in pairs(t) do parts[#parts+1] = k .. '=' .. tostring(v) end
          table.sort(parts)
          return '{' .. table.concat(parts, ',') .. '}'
        end,
        JSONDecode = function(_, s) return { valid = s:find('"valid":true') ~= nil } end,
        PostAsync = function(_, url, body, ct, redirect)
          if not url:find('/api/v1/validate') then error('bad url: ' .. tostring(url)) end
          if not body:find('key=FOX') then error('bad body: ' .. tostring(body)) end
          return '{"valid":true,"expires_at":4102444800000}'
        end,
      }
      game = { GetService = function(_, name)
        assert(name == 'HttpService')
        return HttpService
      end }
      Enum = { HttpContentType = { ApplicationJson = 'Json' } }
      SERVER = 'http://stub.example'
    `;
    // point the example at our stub server var (it declares local SERVER —
    // override after load instead): run, then assert output.
    // Wrap in an IIFE: the example ends with a top-level `return` (legal as
    // a standalone script) — inside a function body it stays legal when we
    // append our own print afterwards.
    const r = runLua(`${prelude}\nlocal okv, info = (function()\n${src}\nend)()\nassert(okv == true, 'example must return true')\nprint('EXAMPLE_DONE')`);
    assert.equal(r.error, null, r.error);
    assert.match(r.output, /\[foxforge\] VALID/, `example must print VALID, got: ${r.output}`);
    assert.match(r.output, /EXAMPLE_DONE/);
  });

  test('go example compiles and shows contextual help', { skip: !GO }, () => {
    const ex = path.join(ROOT, 'examples/go/license-check.go');
    const r = spawnSync('go', ['run', ex, '--help'], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, `go run --help failed: ${r.stderr}`);
    assert.match(r.stdout, /usage:/);
    assert.match(r.stdout, /validates a FOXFORGE license key/);
  });

  test('rust example compiles (bare rustc) and shows contextual help', { skip: !RUSTC }, () => {
    const ex = path.join(ROOT, 'examples/rust/license-check.rs');
    const out = path.join(tmp, 'license-check-bin');
    const c = spawnSync('rustc', ['--edition', '2021', '-O', '-o', out, ex], { encoding: 'utf8', timeout: 120_000 });
    assert.equal(c.status, 0, `rustc failed: ${c.stderr}`);
    const r = spawnSync(out, ['--help'], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /usage:/);
    assert.match(r.stdout, /validates a FOXFORGE license key/);
  });

  test('CLI --help is contextual (commands + usage, exit0)', () => {
    const r = spawnSync(process.execPath, ['packages/cli/src/index.js', '--help'], {
      encoding: 'utf8', cwd: ROOT, timeout: 15_000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /usage\s+foxforge/);
    assert.match(r.stdout, /protect/);
    assert.match(r.stdout, /keys/);
    assert.match(r.stdout, /doctor/);
  });
});
