/**
 * Phase 1d — federation sweep (ROADMAP §1d).
 * Attack/boundary lens (REBUILD-PLAN §7): repro first (RED), fix → GREEN.
 *
 * BUG-016  node-side upsert set hwids=excluded.hwids — central's list
 *          (typically '[]', central never sees node validations) WIPED
 *          node-local device bindings on every sync → device limit got
 *          a fresh slot per sync (bypass) and legit devices churned.
 *          Fix: union merge (both sides were legitimately bound).
 * BUG-017  cursor = data.next_cursor with a malformed central response
 *          (missing next_cursor) → undefined bind → syncOnce THROWS
 *          every cycle (interval swallows it; manual callers crash).
 *          Fix: keep previous cursor when next_cursor is absent.
 *
 * Uses a stubbed fetch against a real temp DB — no dual-server boot.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, migrate } from '../../server/src/db/index.js';
import { createFedSync } from '../../server/src/services/fedsync.js';

const SLUG = 'p1d-app';
const LOCAL_DEVICE = 'aa'.repeat(32);
const CENTRAL_DEVICE = 'bb'.repeat(32);
const KEY = 'FOX-0123456789ABCDEF-12345678';

describe('Phase 1d · federation sweep', () => {
  let tmp, db, realFetch;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p1d-'));
    realFetch = globalThis.fetch;
    db = await openDb(path.join(tmp, 'x.db'));
    migrate(db);
    // app already present on the node (created by an earlier sync)
    const appIns = db.prepare(
      'INSERT INTO apps (slug, name, status, key_prefix, key_check_salt, hwid_salt, sign_priv, sign_pub, created_at, default_devices) VALUES (?,?,?,?,?,?,?,?,?,?)'
    ).run(SLUG, 'P1D', 'active', 'FOX', Buffer.alloc(32, 1), Buffer.alloc(32, 2), 'PRIV', 'PUB', Date.now(), 1);
    const appId = Number(appIns.lastInsertRowid);
    db.prepare(
      'INSERT INTO licenses (app_id, key, expiry_type, expires_at, max_devices, hwids, status, note, created_at) VALUES (?,?,?,?,?,?,?,?,?)'
    ).run(appId, KEY, 'monthly', Date.now() + 86_400_000, 1, JSON.stringify([LOCAL_DEVICE]), 'active', '', Date.now());
  });

  after(() => {
    globalThis.fetch = realFetch;
    db?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const mkSync = () => createFedSync({
    config: { fed: { centralUrl: 'http://central.test', nodeId: 'fed_test', secret: 's3cret', slug: SLUG, intervalMs: 0 } },
    db,
    audit: { record: () => {} },
  });

  const stubCentral = (payload) => {
    globalThis.fetch = async () => new Response(JSON.stringify(payload), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };

  const centralItem = (hwids) => ({
    id: 7, key: KEY, expiry_type: 'monthly', expires_at: Date.now() + 86_400_000,
    max_devices: 1, hwids, status: 'active', note: '', created_at: Date.now(),
  });
  const centralApp = () => ({
    slug: SLUG, name: 'P1D', status: 'active', key_prefix: 'FOX',
    key_check_salt: '11'.repeat(32), hwid_salt: '22'.repeat(32),
    sign_priv: 'PRIV2', sign_pub: 'PUB2', created_at: Date.now(), default_devices: 1,
  });
  const localHwids = () => JSON.parse(db.prepare('SELECT hwids FROM licenses WHERE key = ?').get(KEY).hwids);

  // ── BUG-016 ─────────────────────────────────────────────────────
  test('BUG-016: sync never wipes node-local device bindings (union merge)', async () => {
    stubCentral({
      items: [centralItem('[]')], // central has never seen a validation
      next_cursor: 7, has_more: false, batch_limit: 100, app: centralApp(),
    });
    const out = await mkSync().syncOnce();
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.ok(localHwids().includes(LOCAL_DEVICE),
      `local binding must survive sync (device-limit integrity), got ${localHwids()}`);

    // central-bound device merges in — union, not overwrite
    stubCentral({
      items: [centralItem(JSON.stringify([CENTRAL_DEVICE]))],
      next_cursor: 8, has_more: false, batch_limit: 100, app: centralApp(),
    });
    await mkSync().syncOnce();
    const merged = localHwids();
    assert.ok(merged.includes(LOCAL_DEVICE), 'local kept after merge');
    assert.ok(merged.includes(CENTRAL_DEVICE), 'central added by merge');

    // corrupt central hwids must not destroy local bindings either
    stubCentral({
      items: [centralItem('not-json')],
      next_cursor: 9, has_more: false, batch_limit: 100, app: centralApp(),
    });
    await mkSync().syncOnce();
    assert.ok(localHwids().includes(LOCAL_DEVICE), 'corrupt central hwids → keep local');
  });

  // ── BUG-017 ─────────────────────────────────────────────────────
  test('BUG-017: malformed central response (no next_cursor) does not crash sync', async () => {
    stubCentral({
      items: [centralItem('[]')],
      // next_cursor intentionally missing
      has_more: false, batch_limit: 100, app: centralApp(),
    });
    const sync = mkSync();
    const out = await sync.syncOnce(); // must resolve, not throw
    assert.equal(out.ok, true, JSON.stringify(out));
    const state = db.prepare('SELECT cursor FROM fed_state WHERE slug = ?').get(SLUG);
    assert.ok(state && Number.isInteger(state.cursor), `cursor stays an integer, got ${JSON.stringify(state)}`);
    // second run also healthy (no poisoned state)
    stubCentral({
      items: [], next_cursor: state.cursor, has_more: false, batch_limit: 100, app: centralApp(),
    });
    const out2 = await sync.syncOnce();
    assert.equal(out2.ok, true, JSON.stringify(out2));
  });
});
