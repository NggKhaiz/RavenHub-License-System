/**
 * P8.8 / D — prepared-statement cache: one native prepare per (db, sql),
 * every later call is a cache hit (no re-prepare overhead on hot paths).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { stmtCached } from '../../server/src/db/index.js';

describe('stmt cache (D)', () => {
  test('second call with the same sql is a cache hit (single prepare)', () => {
    let prepares = 0;
    const stmt = { get: () => 'hit' };
    const fakeDb = {
      prepare(sql) {
        prepares++;
        assert.equal(sql, 'SELECT 1');
        return stmt;
      },
    };
    const a = stmtCached(fakeDb, 'SELECT 1');
    const b = stmtCached(fakeDb, 'SELECT 1');
    assert.equal(prepares, 1, 'exactly one native prepare');
    assert.equal(a, b, 'same statement object returned');
    assert.equal(a.get(), 'hit');
  });

  test('different sql → different statements; different db → independent caches', () => {
    let p1 = 0;
    let p2 = 0;
    const d1 = { prepare: () => { p1++; return { id: 'd1' }; } };
    const d2 = { prepare: () => { p2++; return { id: 'd2' }; } };
    stmtCached(d1, 'A');
    stmtCached(d1, 'A');
    stmtCached(d1, 'B');
    stmtCached(d2, 'A');
    assert.equal(p1, 2, 'two prepares for two SQL strings on one db');
    assert.equal(p2, 1, 'other db prepares its own');
  });

  test('real better-sqlite3: repeated hot-path query never re-prepares', async () => {
    const Database = (await import('better-sqlite3')).default;
    const raw = new Database(':memory:');
    raw.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
    raw.prepare('INSERT INTO t (v) VALUES (?)').run('x');
    let prepares = 0;
    const counting = {
      prepare(sql) {
        prepares++;
        return raw.prepare(sql);
      },
    };
    const sql = 'SELECT v FROM t WHERE id = ?';
    for (let i = 0; i < 100; i++) stmtCached(counting, sql).get(1);
    assert.equal(prepares, 1, '100 reads → 1 prepare');
    raw.close();
  });
});
