/**
 * Plan §B4/§B5 — input gates must fail CLOSED WITHOUT touching the DB.
 * A counting proxy around the db wrapper proves zero queries on malformed
 * input (hwid/slug/key format) for both validation channels.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-gates-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'gates.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '100000';
process.env.RATE_LIMIT_IP = '100000';
process.env.RATE_LIMIT_AUTH = '500';
process.env.RATE_LIMIT_VALIDATE = '100000';

const { loadConfig } = await import('../../server/src/config.js');
const { openDb, migrate } = await import('../../server/src/db/index.js');
const { createLicenseService } = await import('../../server/src/services/license.js');

let license;
let queries = 0;

/** Count every statement execution (get/all/run) the service performs. */
function countingDb(real) {
  return new Proxy(real, {
    get(t, prop, recv) {
      if (prop !== 'prepare') return Reflect.get(t, prop, recv);
      return (sql) => {
        const stmt = t.prepare(sql);
        return {
          get: (...a) => { queries++; return stmt.get(...a); },
          all: (...a) => { queries++; return stmt.all(...a); },
          run: (...a) => { queries++; return stmt.run(...a); },
        };
      };
    },
  });
}

before(async () => {
  const config = loadConfig({ withIdentity: true });
  const real = await openDb(config.dbPath);
  migrate(real);
  const audit = { record() {}, recordDeferred() {}, verify: () => ({ ok: true }) };
  license = createLicenseService({
    db: countingDb(real), config, audit, identity: config.identity,
  });
});

after(() => {
  for (const k of ['DATA_DIR', 'DB_PATH']) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('validate input gates (zero-query fail-closed)', () => {
  test('malformed hwid → INVALID_FORMAT with ZERO DB queries', () => {
    const before = queries;
    for (const hwid of ['zz', 'not-hex', 'A'.repeat(64), 'a'.repeat(63), '', null, 42]) {
      assert.throws(
        () => license.simpleValidate({ slug: 'any-app', key: 'FOX-0123456789ABCDEF-01234567', hwid }),
        (e) => e.code === 'INVALID_FORMAT',
        `hwid ${JSON.stringify(hwid)} must fail closed`,
      );
    }
    assert.equal(queries, before, 'no DB query may run for malformed input');
  });

  test('missing/non-string slug or key → INVALID_FORMAT with ZERO DB queries', () => {
    const before = queries;
    const hwid = 'a'.repeat(64);
    for (const bad of [
      { slug: undefined, key: 'K', hwid },
      { slug: 7, key: 'K', hwid },
      { slug: 's', key: null, hwid },
      { slug: 's', key: { toString: () => 'x' }, hwid },
    ]) {
      assert.throws(() => license.simpleValidate(bad), (e) => e.code === 'INVALID_FORMAT');
    }
    assert.equal(queries, before, 'gate runs before any query');
  });

  test('valid-format input DOES reach the DB (control — gate not over-eager)', () => {
    const before = queries;
    assert.throws(
      () => license.simpleValidate({ slug: 'no-such-app', key: 'FOX-0123456789ABCDEF-01234567', hwid: 'a'.repeat(64) }),
      (e) => e.code === 'INVALID_FORMAT',
    );
    assert.ok(queries > before, 'unknown-app path must query (app lookup) — proves the counter works');
  });
});
