/**
 * P5 — engines go + rust: fail-closed toolchain contract, source rendering,
 * and (when toolchains exist) a real gated build. No toolchain in this env →
 * the critical assertions are: refuse to emit an ungated binary + correct sources.
 */
import { test, describe, before } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cfg = {
  v: 1, slug: 'demo', apiBase: 'http://127.0.0.1:1',
  checkSalt: 'ab'.repeat(32), hwidSalt: 'cd'.repeat(32),
  publicKey: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEx',
};

describe('engine go', () => {
  let go;
  before(async () => { go = await import('../../packages/engines/go/src/index.js'); });

  test('renderSources: gate file + config + module', () => {
    const s = go.renderSources(cfg, 'standard', 'main.go');
    assert.ok(s['go.mod'].includes('module foxforge_build'));
    assert.ok(s['ff_config.go'].includes('"slug": "demo"'));
    const gate = s['ff_license.go'];
    assert.ok(gate.includes('func init()'), 'gate must run via init (before main)');
    assert.ok(gate.includes('FF1|keycheck2|'), 'v2 domain supported');
    assert.ok(gate.includes('FF1|keycheck|'), 'v1 domain supported');
    assert.ok(gate.includes('hmac.Equal'), 'constant-time compare');
    assert.ok(gate.includes('/api/v1/validate'), 'online validate wired');
    assert.ok(gate.includes('os.Exit(3)'), 'fail-closed deny');
    assert.ok(gate.includes('FOXFORGE_LICENSE_KEY'), 'key from env');
  });

  test('fail-closed: no go toolchain → TOOLCHAIN_MISSING, no binary', async () => {
    if (go.hasGo()) return; // toolchain present → covered by build test below
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-go-'));
    const entry = path.join(tmp, 'main.go');
    fs.writeFileSync(entry, 'package main\n\nfunc main() {}\n');
    await assert.rejects(
      () => go.protect({ entry, out: path.join(tmp, 'dist'), profile: 'standard', licenseConfig: cfg }),
      (e) => e.code === 'TOOLCHAIN_MISSING'
    );
    assert.equal(fs.existsSync(path.join(tmp, 'dist')), false, 'must not create output at all');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('invalid inputs rejected before toolchain check', async () => {
    await assert.rejects(
      () => go.protect({ entry: 'x.go', out: '/tmp/x', licenseConfig: { v: 2 } }),
      /licenseConfig invalid/
    );
    await assert.rejects(
      () => go.protect({ entry: 'x.go', out: '/tmp/x', licenseConfig: cfg, profile: 'mega' }),
      /profile/
    );
  });

  const goInstalled = (() => { try { return spawnSync('go', ['version']).status === 0; } catch { return false; } })();
  test('real build + gate behavior (only when go installed)', { skip: !goInstalled }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-go-b-'));
    const entry = path.join(tmp, 'hello.go');
    fs.writeFileSync(entry, 'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println("HELLO-FF") }\n');
    const r = await go.protect({ entry, out: path.join(tmp, 'dist'), profile: 'lite', licenseConfig: { ...cfg, apiBase: '' } });
    assert.ok(fs.existsSync(r.out));
    // without key → exit3, no output
    const bad = spawnSync(r.out, [], { encoding: 'utf8', env: { ...process.env, FOXFORGE_LICENSE_KEY: '' } });
    assert.equal(bad.status, 3);
    assert.ok(!bad.stdout.includes('HELLO-FF'));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('engine rust', () => {
  let rs;
  before(async () => { rs = await import('../../packages/engines/rust/src/index.js'); });

  test('renderSources: wrapper + std-only gate + hardened profile', () => {
    const s = rs.renderSources(cfg, 'extreme', 'app.rs');
    assert.ok(s['Cargo.toml'].includes('strip = true'));
    assert.ok(s['Cargo.toml'].includes('panic = "abort"'));
    assert.ok(s['Cargo.toml'].includes('lto = true'));
    assert.ok(s['src/main.rs'].includes('ff_license::gate();'), 'gate BEFORE user main');
    assert.ok(s['src/main.rs'].includes('mod user_entry;'));
    const gate = s['src/ff_license.rs'];
    assert.ok(gate.includes('CFG_PLACEHOLDER') === false, 'config substituted');
    assert.ok(gate.includes('slug=demo'));
    assert.ok(gate.includes('fn precheck'));
    assert.ok(gate.includes('hmac_sha256'));
    assert.ok(gate.includes('FF1|keycheck2|'));
    assert.ok(gate.includes('exit(3)'));
    assert.ok(!gate.includes('serde') && !gate.includes('reqwest'), 'zero external deps (offline build)');
  });

  test('fail-closed: no cargo → TOOLCHAIN_MISSING, no output', async () => {
    if (rs.hasCargo()) return;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-rs-'));
    const entry = path.join(tmp, 'app.rs');
    fs.writeFileSync(entry, 'fn main() {}\n');
    await assert.rejects(
      () => rs.protect({ entry, out: path.join(tmp, 'dist'), profile: 'lite', licenseConfig: cfg }),
      (e) => e.code === 'TOOLCHAIN_MISSING'
    );
    assert.equal(fs.existsSync(path.join(tmp, 'dist')), false);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
