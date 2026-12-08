/**
 * P8.8 / D — boot budget (DoD: cold start <2s) + structured boot metric.
 * Uses an isolated DB with the standard env-before-import harness.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-boot-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'boot.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500';
process.env.RATE_LIMIT_VALIDATE = '100000';

const { loadConfig } = await import('../../server/src/config.js');
const { createApp } = await import('../../server/src/app.js');

let central, srv;

before(async () => {
  const config = loadConfig({ withIdentity: true });
  const t0 = performance.now();
  central = await createApp(config);
  // budget measured end-to-end including first listen setup below
  srv = central.app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const total = performance.now() - t0;
  assert.ok(total < 2000, `cold start ${total.toFixed(0)}ms must be <2000ms`);
  assert.ok(typeof central.bootMs === 'number' && central.bootMs < 2000,
    `bootMs metric ${central.bootMs} must be a number <2000`);
});

after(async () => {
  srv?.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe('boot budget (D)', () => {
  test('createApp reports bootMs under the 2s cold-start budget', () => {
    assert.ok(central.bootMs >= 0);
    assert.ok(central.bootMs < 2000, `bootMs=${central.bootMs}`);
  });

  test('createApp exposes the full service surface', () => {
    for (const k of ['app', 'db', 'audit', 'license', 'builds', 'bootMs']) {
      assert.ok(k in central, `missing ${k}`);
    }
  });
});
