/**
 * P8.8 / I1+I2 — CLI polish: completion generation + update check logic.
 * fetch is mocked (sandbox TLS interception cannot reach api.github.com).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/cli/src/index.js');

function run(args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, ...env },
  });
}

describe('completion generation (I2)', () => {
  test('bash script contains the command table and compgen', () => {
    const r = run(['completion', 'bash']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /complete -F _foxforge_completions foxforge/);
    assert.match(r.stdout, /doctor/);
    assert.match(r.stdout, /completion/);
    assert.match(r.stdout, /update/);
  });

  test('zsh script starts with #compdef', () => {
    const r = run(['completion', 'zsh']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^#compdef foxforge/);
    assert.match(r.stdout, /keyless/);
  });

  test('fish script uses complete -c foxforge', () => {
    const r = run(['completion', 'fish']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /complete -c foxforge/);
    assert.match(r.stdout, /tui/);
  });

  test('unknown shell → usage + nonzero exit', () => {
    const r = run(['completion', 'powershell']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /bash\|zsh\|fish/);
  });
});

describe('update --check (I1, mocked GitHub)', () => {
  test('update --check with injected argv prints available + exit 0', () => {
    const script = `
      const REAL = globalThis.fetch;
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('api.github.com')) {
          return new Response(JSON.stringify({
            tag_name: 'v9.9.9', html_url: 'https://example.test/rel', assets: [],
          }), { status: 200 });
        }
        return new Response('x', { status: 404 });
      };
      process.argv = [process.execPath, ${JSON.stringify(CLI)}, 'update', '--check'];
      await import(${JSON.stringify(CLI)});
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /update available 8\.0\.0 → 9\.9\.9/);
    assert.match(r.stdout, /foxforge update/); // --check hint, no download
    assert.doesNotMatch(r.stdout, /SHA256 verified/);
  });

  test('up-to-date release reports up to date', () => {
    const script = `
      globalThis.fetch = async (url) => {
        if (String(url).includes('api.github.com')) {
          return new Response(JSON.stringify({ tag_name: 'v1.0.0', html_url: 'u', assets: [] }), { status: 200 });
        }
        return new Response('x', { status: 404 });
      };
      process.argv = [process.execPath, ${JSON.stringify(CLI)}, 'update', '--check'];
      await import(${JSON.stringify(CLI)});
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /up to date/);
  });

  test('network failure → nonzero exit, nothing changed (fail-closed)', () => {
    const script = `
      globalThis.fetch = async () => { throw new Error('ECONNREFUSED'); };
      process.argv = [process.execPath, ${JSON.stringify(CLI)}, 'update', '--check'];
      await import(${JSON.stringify(CLI)});
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /update check failed/);
  });
});
