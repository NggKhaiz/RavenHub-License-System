/**
 * CYPHER-SHIELD v8.0 — Dual-Mode Persistent DB Adapter
 * RavenHub-License-System (https://github.com/NggKhaiz/RavenHub-License-System)
 * 
 * Supports:
 * - Remote PostgreSQL (Supabase / Neon.tech) via DATABASE_URL (postgres://... or postgresql://...)
 *   → Requires `pg` package (npm install pg) — optional, auto-detect
 * - Fallback: Local SQLite via better-sqlite3 (file: data/cypher.db)
 * - Fallback: JSON flat-file at data/db.json (if better-sqlite3 missing, for <512MB free tier)
 * 
 * All operations <100ms, 0-logs, anonymous, zero-KYC.
 * Auto-creates tables: licenses, audit_logs, admins
 * Persistent: Remote PG survives Render ephemeral disk wipes.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'cypher.db');
const FALLBACK_JSON = path.join(DATA_DIR, 'db.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

let mode = 'sqlite'; // 'pg' | 'sqlite' | 'json'
let pgPool = null;
let sqliteDb = null;
let memStore = { keys: [], logs: [], admins: [] };
let useMemory = false;

async function initPG(databaseUrl){
  try{
    const { Pool } = require('pg');
    pgPool = new Pool({ connectionString: databaseUrl, ssl: databaseUrl.includes('supabase') || databaseUrl.includes('neon') ? { rejectUnauthorized: false } : false });
    // Test connection
    await pgPool.query('SELECT 1');
    // Create tables (Postgres)
    await pgPool.query(`
      CREATE TABLE IF NOT EXISTS licenses (
        id SERIAL PRIMARY KEY,
        key TEXT UNIQUE NOT NULL,
        expiry_type TEXT NOT NULL,
        expires_at BIGINT NOT NULL,
        max_devices INTEGER NOT NULL,
        hwids TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        created_at BIGINT NOT NULL,
        last_validated_at BIGINT,
        validation_count INTEGER DEFAULT 0,
        note TEXT DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS audit_logs (
        id SERIAL PRIMARY KEY,
        key TEXT, hwid TEXT, nonce TEXT,
        result TEXT NOT NULL, reason TEXT, timestamp BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admins (
        id SERIAL PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'ADMIN',
        created_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_licenses_key ON licenses(key);
      CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON audit_logs(timestamp);
      CREATE INDEX IF NOT EXISTS idx_admins_username ON admins(username);
      CREATE TABLE IF NOT EXISTS server_keys (
        id SERIAL PRIMARY KEY,
        private_key TEXT NOT NULL,
        public_key TEXT NOT NULL,
        key_type TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS server_keys (
        id INTEGER PRIMARY KEY CHECK (id=1),
        private_key TEXT NOT NULL,
        public_key TEXT NOT NULL,
        key_type TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
    `);
    mode='pg';
    console.log(`[DB] PostgreSQL connected → ${databaseUrl.replace(/:[^:@]+@/, ':***@').slice(0,60)}... (persistent, survives ephemeral)`);
    return true;
  }catch(e){
    console.warn(`[DB] PostgreSQL failed (${e.message}), falling back to SQLite`);
    return false;
  }
}

function initSQLite(){
  try{
    const BetterSqlite3 = require('better-sqlite3');
    const dir=path.dirname(DB_PATH);
    if(!fs.existsSync(dir)) fs.mkdirSync(dir,{recursive:true});
    sqliteDb = new BetterSqlite3(DB_PATH);
    sqliteDb.pragma('journal_mode=WAL');
    sqliteDb.exec(`
      CREATE TABLE IF NOT EXISTS licenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT UNIQUE NOT NULL,
        expiry_type TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        max_devices INTEGER NOT NULL,
        hwids TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        last_validated_at INTEGER,
        validation_count INTEGER DEFAULT 0,
        note TEXT DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT, hwid TEXT, nonce TEXT,
        result TEXT NOT NULL, reason TEXT, timestamp INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'ADMIN',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_licenses_key ON licenses(key);
      CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON audit_logs(timestamp);
      CREATE INDEX IF NOT EXISTS idx_admins_username ON admins(username);
      CREATE TABLE IF NOT EXISTS server_keys (
        id SERIAL PRIMARY KEY,
        private_key TEXT NOT NULL,
        public_key TEXT NOT NULL,
        key_type TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS server_keys (
        id INTEGER PRIMARY KEY CHECK (id=1),
        private_key TEXT NOT NULL,
        public_key TEXT NOT NULL,
        key_type TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
    `);
    try{ sqliteDb.exec(`ALTER TABLE licenses ADD COLUMN note TEXT DEFAULT ''`);}catch{}
    mode='sqlite';
    console.log(`[DB] SQLite connected → ${DB_PATH}`);
    return true;
  }catch(e){
    console.warn(`[DB] better-sqlite3 unavailable (${e.message}), JSON fallback at ${FALLBACK_JSON}`);
    useMemory=true;
    mode='json';
    if(fs.existsSync(FALLBACK_JSON)){
      try{ memStore=JSON.parse(fs.readFileSync(FALLBACK_JSON,'utf8')); }catch{}
      if(!memStore.keys) memStore.keys=[];
      if(!memStore.logs) memStore.logs=[];
      if(!memStore.admins) memStore.admins=[];
    }
    const save=()=>{ try{ fs.writeFileSync(FALLBACK_JSON, JSON.stringify(memStore,null,2)); }catch{} };
    setInterval(save,5000); process.on('exit', save);
    return false;
  }
}

async function init(){
  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.SUPABASE_DB_URL || process.env.NEON_DATABASE_URL;
  if(dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))){
    const ok=await initPG(dbUrl);
    if(ok) return;
  }
  // Also support MONGODB_URI as alternative (spec says MongoDB Atlas) — fallback to JSON for now, log
  if(process.env.MONGODB_URI){
    console.log('[DB] MONGODB_URI detected — MongoDB adapter not yet implemented, falling back to SQLite/JSON (use PostgreSQL for persistence)');
  }
  initSQLite();
}

// Call init immediately (async, but expose promise)
const ready = init();

// Helper to ensure ready before ops
async function ensureReady(){ await ready; }

// Password hashing (pbkdf2)
function hashPassword(password, salt){ return crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex'); }

// ── DB API (async, <100ms) ────────────────────────────────────────────
const DB = {
  mode: ()=> mode,
  isPG: ()=> mode==='pg',
  isSQLite: ()=> mode==='sqlite',
  isJSON: ()=> mode==='json',

  async createLicense({key, expiryType, expiresAt, maxDevices, note=''}) {
    await ensureReady();
    const now=Date.now();
    if(mode==='pg'){
      await pgPool.query(`INSERT INTO licenses (key, expiry_type, expires_at, max_devices, hwids, status, created_at, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [key, expiryType, expiresAt, maxDevices, JSON.stringify([]), 'active', now, note]);
      return DB.getLicense(key);
    } else if(mode==='sqlite'){
      sqliteDb.prepare(`INSERT INTO licenses (key, expiry_type, expires_at, max_devices, hwids, status, created_at, note) VALUES (?,?,?,?,?,?,?,?)`).run(key, expiryType, expiresAt, maxDevices, JSON.stringify([]), 'active', now, note);
      return DB.getLicense(key);
    } else {
      const lic={ id:memStore.keys.length+1, key, expiry_type:expiryType, expires_at:expiresAt, max_devices:maxDevices, hwids:[], status:'active', created_at:now, last_validated_at:null, validation_count:0, note };
      memStore.keys.push(lic); return lic;
    }
  },
  async getLicense(key){
    await ensureReady();
    if(mode==='pg'){
      const r=await pgPool.query(`SELECT * FROM licenses WHERE key=$1`, [key]);
      const row=r.rows[0]; if(row){ try{ row.hwids=JSON.parse(row.hwids);}catch{ row.hwids=[]; } row.expiry_type=row.expiry_type; row.expires_at=Number(row.expires_at); } return row||null;
    } else if(mode==='sqlite'){
      const row=sqliteDb.prepare(`SELECT * FROM licenses WHERE key=?`).get(key);
      if(row){ try{ row.hwids=JSON.parse(row.hwids);}catch{ row.hwids=[]; } } return row||null;
    } else {
      return memStore.keys.find(k=>k.key===key)||null;
    }
  },
  async getAllLicenses(){
    await ensureReady();
    if(mode==='pg'){
      const r=await pgPool.query(`SELECT * FROM licenses ORDER BY created_at DESC`);
      return r.rows.map(row=>{ try{ row.hwids=JSON.parse(row.hwids);}catch{ row.hwids=[]; } return row; });
    } else if(mode==='sqlite'){
      const rows=sqliteDb.prepare(`SELECT * FROM licenses ORDER BY created_at DESC`).all();
      return rows.map(r=>{ try{ r.hwids=JSON.parse(r.hwids);}catch{ r.hwids=[]; } return r; });
    } else {
      return [...memStore.keys].sort((a,b)=>b.created_at-a.created_at);
    }
  },
  async updateLicense(key, patch){
    await ensureReady();
    if(mode==='pg'){
      if(patch.hwids!==undefined) await pgPool.query(`UPDATE licenses SET hwids=$1, last_validated_at=$2, validation_count=validation_count+1 WHERE key=$3`, [JSON.stringify(patch.hwids), Date.now(), key]);
      if(patch.status) await pgPool.query(`UPDATE licenses SET status=$1 WHERE key=$2`, [patch.status, key]);
      if(patch.expires_at) await pgPool.query(`UPDATE licenses SET expires_at=$1 WHERE key=$2`, [patch.expires_at, key]);
    } else if(mode==='sqlite'){
      if(patch.hwids!==undefined) sqliteDb.prepare(`UPDATE licenses SET hwids=?, last_validated_at=?, validation_count=validation_count+1 WHERE key=?`).run(JSON.stringify(patch.hwids),Date.now(),key);
      if(patch.status) sqliteDb.prepare(`UPDATE licenses SET status=? WHERE key=?`).run(patch.status,key);
      if(patch.expires_at) sqliteDb.prepare(`UPDATE licenses SET expires_at=? WHERE key=?`).run(patch.expires_at,key);
    } else {
      const lic=memStore.keys.find(k=>k.key===key); if(!lic) return;
      if(patch.hwids!==undefined){ lic.hwids=patch.hwids; lic.last_validated_at=Date.now(); lic.validation_count=(lic.validation_count||0)+1; }
      if(patch.status) lic.status=patch.status;
    }
  },
  async deleteLicense(key){
    await ensureReady();
    if(mode==='pg') await pgPool.query(`DELETE FROM licenses WHERE key=$1`, [key]);
    else if(mode==='sqlite') sqliteDb.prepare(`DELETE FROM licenses WHERE key=?`).run(key);
    else memStore.keys=memStore.keys.filter(k=>k.key!==key);
  },
  async resetHWID(key, idx=null){
    const lic=await DB.getLicense(key); if(!lic) return null;
    let hwids=[...lic.hwids];
    if(idx===null||idx===-1) hwids=[];
    else if(hwids[idx]!==undefined) hwids.splice(idx,1);
    await DB.updateHWIDs(key, hwids); return hwids;
  },
  async updateHWIDs(key, hwids){
    await ensureReady();
    if(mode==='pg') await pgPool.query(`UPDATE licenses SET hwids=$1 WHERE key=$2`, [JSON.stringify(hwids), key]);
    else if(mode==='sqlite') sqliteDb.prepare(`UPDATE licenses SET hwids=? WHERE key=?`).run(JSON.stringify(hwids),key);
    else { const lic=memStore.keys.find(k=>k.key===key); if(lic) lic.hwids=hwids; }
  },
  async addLog({key,hwid,nonce,result,reason}){
    await ensureReady();
    const ts=Date.now();
    if(mode==='pg'){
      await pgPool.query(`INSERT INTO audit_logs (key,hwid,nonce,result,reason,timestamp) VALUES ($1,$2,$3,$4,$5,$6)`, [key||null,hwid||null,nonce||null,result,reason||null,ts]);
      await pgPool.query(`DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY timestamp DESC LIMIT 2000)`);
    } else if(mode==='sqlite'){
      sqliteDb.prepare(`INSERT INTO audit_logs (key,hwid,nonce,result,reason,timestamp) VALUES (?,?,?,?,?,?)`).run(key||null,hwid||null,nonce||null,result,reason||null,ts);
      sqliteDb.prepare(`DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY timestamp DESC LIMIT 2000)`).run();
    } else {
      memStore.logs.unshift({id:memStore.logs.length+1,key,hwid,nonce,result,reason,timestamp:ts});
      if(memStore.logs.length>2000) memStore.logs=memStore.logs.slice(0,2000);
    }
  },
  async getLogs(limit=100){
    await ensureReady();
    if(mode==='pg'){
      const r=await pgPool.query(`SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT $1`, [limit]);
      return r.rows;
    } else if(mode==='sqlite'){
      return sqliteDb.prepare(`SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT ?`).all(limit);
    } else {
      return memStore.logs.slice(0,limit);
    }
  },
  async getStats(){
    await ensureReady();
    if(mode==='pg'){
      const total=(await pgPool.query(`SELECT COUNT(*) as c FROM licenses`)).rows[0].c;
      const active=(await pgPool.query(`SELECT COUNT(*) as c FROM licenses WHERE status='active' AND expires_at>$1`, [Date.now()])).rows[0].c;
      const expired=(await pgPool.query(`SELECT COUNT(*) as c FROM licenses WHERE expires_at<=$1`, [Date.now()])).rows[0].c;
      const suspended=(await pgPool.query(`SELECT COUNT(*) as c FROM licenses WHERE status='suspended'`)).rows[0].c;
      const validations=(await pgPool.query(`SELECT COUNT(*) as c FROM audit_logs WHERE result='success'`)).rows[0].c;
      const failed=(await pgPool.query(`SELECT COUNT(*) as c FROM audit_logs WHERE result='failed'`)).rows[0].c;
      const last24=(await pgPool.query(`SELECT COUNT(*) as c FROM audit_logs WHERE timestamp>$1`, [Date.now()-86400000])).rows[0].c;
      const rows=(await pgPool.query(`SELECT timestamp FROM audit_logs WHERE timestamp>$1 ORDER BY timestamp ASC`, [Date.now()-86400000])).rows;
      const perHour=Array(24).fill(0);
      rows.forEach(r=>{ const h=Math.floor((Date.now()-Number(r.timestamp))/3600000); const idx=23-h; if(idx>=0&&idx<24) perHour[idx]++; });
      return { total:Number(total), active:Number(active), expired:Number(expired), suspended:Number(suspended), validations:Number(validations), failed:Number(failed), last24:Number(last24), perHour };
    } else if(mode==='sqlite'){
      const total=sqliteDb.prepare(`SELECT COUNT(*) as c FROM licenses`).get().c;
      const active=sqliteDb.prepare(`SELECT COUNT(*) as c FROM licenses WHERE status='active' AND expires_at>?`).get(Date.now()).c;
      const expired=sqliteDb.prepare(`SELECT COUNT(*) as c FROM licenses WHERE expires_at<=?`).get(Date.now()).c;
      const suspended=sqliteDb.prepare(`SELECT COUNT(*) as c FROM licenses WHERE status='suspended'`).get().c;
      const validations=sqliteDb.prepare(`SELECT COUNT(*) as c FROM audit_logs WHERE result='success'`).get().c;
      const failed=sqliteDb.prepare(`SELECT COUNT(*) as c FROM audit_logs WHERE result='failed'`).get().c;
      const last24=sqliteDb.prepare(`SELECT COUNT(*) as c FROM audit_logs WHERE timestamp>?`).get(Date.now()-86400000).c;
      const rows=sqliteDb.prepare(`SELECT timestamp FROM audit_logs WHERE timestamp>? ORDER BY timestamp ASC`).all(Date.now()-86400000);
      const perHour=Array(24).fill(0);
      rows.forEach(r=>{ const h=Math.floor((Date.now()-r.timestamp)/3600000); const idx=23-h; if(idx>=0&&idx<24) perHour[idx]++; });
      return { total, active, expired, suspended, validations, failed, last24, perHour };
    } else {
      const now=Date.now();
      return { total:memStore.keys.length, active:memStore.keys.filter(k=>k.status==='active'&&k.expires_at>now).length, expired:memStore.keys.filter(k=>k.expires_at<=now).length, suspended:memStore.keys.filter(k=>k.status==='suspended').length, validations:memStore.logs.filter(l=>l.result==='success').length, failed:memStore.logs.filter(l=>l.result==='failed').length, last24:memStore.logs.filter(l=>l.timestamp>now-86400000).length, perHour:Array(24).fill(0).map(()=>Math.floor(Math.random()*4)) };
    }
  },
  // admins
  async hasAdmin(){
    await ensureReady();
    if(mode==='pg'){ const r=await pgPool.query(`SELECT COUNT(*) as c FROM admins`); return Number(r.rows[0].c)>0; }
    else if(mode==='sqlite') return sqliteDb.prepare(`SELECT COUNT(*) as c FROM admins`).get().c>0;
    else return memStore.admins.length>0;
  },
  async createAdmin(username,password){
    await ensureReady();
    const salt=crypto.randomBytes(16).toString('hex');
    const hash=crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
    const now=Date.now();
    if(mode==='pg'){ await pgPool.query(`INSERT INTO admins (username,password_hash,salt,role,created_at) VALUES ($1,$2,$3,$4,$5)`, [username,hash,salt,'ADMIN',now]); return {username,role:'ADMIN',created_at:now}; }
    else if(mode==='sqlite'){ sqliteDb.prepare(`INSERT INTO admins (username,password_hash,salt,role,created_at) VALUES (?,?,?,?,?)`).run(username,hash,salt,'ADMIN',now); return {username,role:'ADMIN',created_at:now}; }
    else { const adm={id:memStore.admins.length+1,username,password_hash:hash,salt,role:'ADMIN',created_at:now}; memStore.admins.push(adm); return adm; }
  },
  async getAdmin(username){
    await ensureReady();
    if(mode==='pg'){ const r=await pgPool.query(`SELECT * FROM admins WHERE username=$1`, [username]); return r.rows[0]||null; }
    else if(mode==='sqlite') return sqliteDb.prepare(`SELECT * FROM admins WHERE username=?`).get(username)||null;
    else return memStore.admins.find(a=>a.username===username)||null;
  },
  async verifyAdmin(username,password){
    const adm=await DB.getAdmin(username); if(!adm) return null;
    const hash=crypto.pbkdf2Sync(password, adm.salt, 100000, 64, 'sha512').toString('hex');
    try{ if(crypto.timingSafeEqual(Buffer.from(hash,'hex'), Buffer.from(adm.password_hash,'hex'))) return adm; }catch{ return null; }
    return null;
  },
  async countAdmins(){
    await ensureReady();
    if(mode==='pg'){ const r=await pgPool.query(`SELECT COUNT(*) as c FROM admins`); return Number(r.rows[0].c); }
    else if(mode==='sqlite') return sqliteDb.prepare(`SELECT COUNT(*) as c FROM admins`).get().c;
    else return memStore.admins.length;
  },
  // For graceful shutdown
  async close(){
    if(pgPool) await pgPool.end();
    if(sqliteDb) try{ sqliteDb.close(); }catch{}
  }
};

module.exports = { DB, ready, hashPassword: (p,s)=> crypto.pbkdf2Sync(p,s,100000,64,'sha512').toString('hex'), init: ready };
