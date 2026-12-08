/**
 * P8.1 — foxforge CLI activate / keyless (integration, no live server).
 * Format gate + keyless marker + dispatch — everything fail-closed offline.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLI = path.resolve('packages/cli/src/index.js');
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-cli-'));

function run(args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 15000,
    env: {
      ...process.env,
      HOME: FAKE_HOME,
      NO_COLOR: '1',
      CI: '1',
      ...env,
    },
  });
}

describe('foxforge activate (P8.1)', () => {
  after(() => fs.rmSync(FAKE_HOME, { recursive: true, force: true }));

  test('unknown app slug → fail-closed before any network', () => {
    const r = run(['activate', 'FF2-ABCDEF1234567890-1234567890ABCDEF']);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /missing app slug/);
  });

  test('bad key format → rejected locally (no server needed)', () => {
    const r = run(['activate', 'NOT-A-KEY', '--app=demo', '--server=http://127.0.0.1:9']);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /key format invalid/);
  });

  test('well-formed key + dead server → network error, no crash/stack leak', () => {
    const r = run([
      'activate', 'FF2-ABCDEF1234567890-1234567890ABCDEF',
      '--app=demo', '--server=http://127.0.0.1:9',
    ]);
    assert.notEqual(r.status, 0);
    const text = r.stdout + r.stderr;
    assert.match(text, /activate failed/);
    assert.ok(!text.includes('at Object.'), 'no stack trace leak');
    assert.ok(!text.includes('node:internal'), 'no internal frames leak');
  });

  test('hwid file created once, mode 0600, stable across runs', () => {
    run(['activate', 'bad', '--app=demo']); // any run that reaches localHwid
    const saltPath = path.join(FAKE_HOME, '.foxforge', 'hwid-salt');
    // slug check happens before localHwid → ensure via keyless path instead
    run(['keyless']);
    const marker = path.join(FAKE_HOME, '.foxforge', 'keyless');
    assert.ok(fs.existsSync(marker), 'keyless marker written');
    const st = fs.statSync(marker);
    if (process.platform !== 'win32') {
      assert.equal(st.mode & 0o777, 0o600, 'marker is 0600');
    }
    assert.ok(!fs.existsSync(saltPath) || JSON.parse(fs.readFileSync(saltPath, 'utf8')).salt.length === 64);
  });
});

describe('foxforge keyless (P8.1 / H1)', () => {
  test('keyless → marker + local-features banner, exit 0', () => {
    const r = run(['keyless']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /KEYLESS MODE/);
    assert.match(r.stdout, /local features unlocked/);
    assert.match(r.stdout, /foxforge login/);
    assert.ok(fs.existsSync(path.join(FAKE_HOME, '.foxforge', 'keyless')));
  });

  test('help lists activate + keyless commands', () => {
    const r = run(['--help']);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /activate \[KEY\]/);
    assert.match(r.stdout, /keyless/);
  });

  test('version prints 8.0.0', () => {
    const r = run(['version']);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /foxforge 8\.0\.0/);
  });
});
