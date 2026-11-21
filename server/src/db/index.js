/**
 * FoxForge DB — dual-runtime SQLite driver (bun:sqlite | better-sqlite3)
 * with fail-closed migrations. Prepared statements only, WAL, sane pragmas.
 */

/** @typedef {{prepare:(sql:string)=>{get:(...a:any[])=>any, all:(...a:any[])=>any[], run:(...a:any[])=>{changes:number|bigint, lastInsertRowid:number|bigint}}, exec:(sql:string)=>void, close:()=>void}} Db */

export async function openDb(dbPath) {
  if (globalThis.Bun) {
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA foreign_keys = ON');
    return wrapBun(db);
  }
  const init = (await import('better-sqlite3')).default;
  const db = new init(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  return wrapNode(db);
}

const cache = new WeakMap();
function cached(obj, sql) {
  let m = cache.get(obj);
  if (!m) { m = new Map(); cache.set(obj, m); }
  let s = m.get(sql);
  if (!s) { s = obj.prepare(sql); m.set(sql, s); }
  return s;
}

function wrapNode(db) {
  return {
    prepare: (sql) => ({
      get: (...a) => cached(db, sql).get(...a),
      all: (...a) => cached(db, sql).all(...a),
      run: (...a) => cached(db, sql).run(...a),
    }),
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
  };
}

function wrapBun(db) {
  return {
    prepare: (sql) => ({
      get: (...a) => cached(db, sql).get(...a),
      all: (...a) => cached(db, sql).all(...a),
      run: (...a) => {
        const r = cached(db, sql).run(...a);
        return { changes: r.changes ?? 0, lastInsertRowid: r.lastInsertRowid ?? 0 };
      },
    }),
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS apps (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  slug           TEXT    NOT NULL UNIQUE,
  name           TEXT    NOT NULL,
  status         TEXT    NOT NULL DEFAULT 'active',
  key_prefix     TEXT    NOT NULL,
  key_check_salt BLOB    NOT NULL,
  hwid_salt      BLOB    NOT NULL,
  sign_priv      TEXT    NOT NULL,
  sign_pub       TEXT    NOT NULL,
  created_at     INTEGER NOT NULL,
  default_devices INTEGER  NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS licenses (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id           INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  key              TEXT    NOT NULL,
  expiry_type      TEXT    NOT NULL,
  expires_at       INTEGER NOT NULL,
  max_devices      INTEGER NOT NULL,
  hwids            TEXT    NOT NULL DEFAULT '[]',
  status           TEXT    NOT NULL DEFAULT 'active',
  note             TEXT    NOT NULL DEFAULT '',
  created_at       INTEGER NOT NULL,
  last_validated_at INTEGER,
  validation_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE (app_id, key)
);

CREATE TABLE IF NOT EXISTS admins (
  username     TEXT PRIMARY KEY,
  password_hash TEXT   NOT NULL,
  totp_secret  TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nonces (
  nonce      TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nonces_created ON nonces(created_at);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id_hash    TEXT PRIMARY KEY,
  username   TEXT    NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        INTEGER NOT NULL,
  actor     TEXT    NOT NULL,
  action    TEXT    NOT NULL,
  subject   TEXT    NOT NULL DEFAULT '',
  detail    TEXT    NOT NULL DEFAULT '{}',
  prev_hash TEXT    NOT NULL,
  hash      TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fed_nodes (
  id           TEXT PRIMARY KEY,
  app_id       INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name         TEXT NOT NULL DEFAULT '',
  secret       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER
);

CREATE TABLE IF NOT EXISTS builds (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL,
  lang        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  error       TEXT NOT NULL DEFAULT '',
  artifact    TEXT NOT NULL DEFAULT '',
  src_path    TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  started_at  INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_builds_status ON builds(status, created_at);

CREATE TABLE IF NOT EXISTS fed_state (
  slug       TEXT PRIMARY KEY,
  cursor     INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
`;

export function migrate(db) {
  db.exec(SCHEMA);
}
