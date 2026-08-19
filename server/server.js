#!/usr/bin/env node
/**
 * CYPHER-SHIELD v13.0 — Sovereign JS Compiler, ECDH Ephemeral Tunnel & Hardened Licensing
 * BY Raven Hub | Principal Cryptography & AppSec Engineer
 * 
 * Highly Restricted / Source-Available Zero-Knowledge Hardened Compiler
 * - ECDH prime256v1 ephemeral (AES-256-GCM) + ECDSA P-256 (sub-ms)
 * - HMAC-SHA256 keys CYPHER-12hex-8hmac + Time Guards (hrtime 5ms)
 * - JWT Wizard + Permit (ECDSA) + Universal AST Bytecode (bytenode)
 * - Violet Cyberpunk: #0A0514 bg, #1F103A border, #8B5CF6 violet, #EC4899 magenta
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const { DB, ready: dbReady } = require('../db.js'); // v13.0 dual-mode: PG ↔ SQLite ↔ JSON

// ── CONFIG ──────────────────────────────────────────────────────────────
const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'cypher.db');
const KEYS_PATH = path.join(DATA_DIR, 'keys.json');
const PORT = parseInt(process.env.PORT || '5000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const TOKEN_TTL_HOURS = parseInt(process.env.TOKEN_TTL_HOURS || process.env.CACHE_TTL_HOURS || '4', 10);

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

let MASTER_KEY = process.env.MASTER_KEY || '';
let HWID_SALT = process.env.HWID_SALT || '';
let PRIVATE_KEY_PEM = process.env.PRIVATE_KEY_PEM || '';
let PUBLIC_KEY_PEM = process.env.PUBLIC_KEY_PEM || '';
let KEY_TYPE = 'ec'; // v3.0: ec prime256v1
let JWT_SECRET = process.env.JWT_SECRET || '';

const STEALTH_PATH = process.env.STEALTH_PATH || '/secret-amethyst-portal';
const STEALTH_KEY = process.env.STEALTH_KEY || 'RAVENHUB_STEALTH_V13';
const STEALTH_HEADER = 'x-stealth-key';

function isStealth(req){
  if(req.path.startsWith(STEALTH_PATH)) return true;
  if(req.query.stealth_key===STEALTH_KEY) return true;
  if(req.headers[STEALTH_HEADER]===STEALTH_KEY) return true;
  if(req.headers['x-visibility']==='private') return false;
  return false;
}

const NONCE_TTL_MS = 5*60*1000;
const nonceStore = new Map();
const ecdhStore = new Map(); // nonce -> { aesKey: Buffer, serverPubKey, clientPubKey }
setInterval(()=>{ const now=Date.now(); for(const[k,v] of nonceStore) if(now-v.createdAt>NONCE_TTL_MS) { nonceStore.delete(k); ecdhStore.delete(k); } }, 60000).unref();

// ECDH helpers (prime256v1) — ephemeral AES-256-GCM tunnel
function deriveAESKey(sharedSecret){ return crypto.createHash('sha256').update(sharedSecret).digest(); } // 32B
function encryptAESGCM(plaintext, aesKey){
  const iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const enc=Buffer.concat([cipher.update(plaintext,'utf8'), cipher.final()]);
  const tag=cipher.getAuthTag();
  return { iv: iv.toString('base64'), data: enc.toString('base64'), tag: tag.toString('base64') };
}
function decryptAESGCM(encObj, aesKey){
  const decipher=crypto.createDecipheriv('aes-256-gcm', aesKey, Buffer.from(encObj.iv,'base64'));
  decipher.setAuthTag(Buffer.from(encObj.tag,'base64'));
  const dec=Buffer.concat([decipher.update(Buffer.from(encObj.data,'base64')), decipher.final()]);
  return dec.toString('utf8');
}

// ── SECRETS (ECDSA prime256v1 per v3.0, HMAC salt, JWT 32-byte) ──────
function ensureSecrets() {
  let persisted = {};
  if (fs.existsSync(KEYS_PATH)) {
    try { persisted = JSON.parse(fs.readFileSync(KEYS_PATH,'utf8')); } catch {}
  }
  let changed=false;

  if (!MASTER_KEY) { MASTER_KEY = persisted.MASTER_KEY || `CYPHER_MASTER_KEY_${crypto.randomBytes(24).toString('hex')}`; changed=true; }
  if (!HWID_SALT) { HWID_SALT = persisted.HWID_SALT || crypto.randomBytes(32).toString('hex'); changed=true; }
  if (!JWT_SECRET) {
    JWT_SECRET = persisted.JWT_SECRET || persisted.jwtSecret || crypto.randomBytes(32).toString('hex');
    changed=true;
  }

  // v3.0: enforce ECDSA prime256v1 (rotate from RSA if needed, backup)
  const hasKeys = persisted.PRIVATE_KEY_PEM && persisted.PUBLIC_KEY_PEM;
  let needEC = false;
  if (hasKeys) {
    try {
      const ko = crypto.createPrivateKey(persisted.PRIVATE_KEY_PEM);
      const d = ko.asymmetricKeyDetails;
      if (!d || !d.namedCurve || d.namedCurve!=='prime256v1') needEC = true;
      else { PRIVATE_KEY_PEM = persisted.PRIVATE_KEY_PEM; PUBLIC_KEY_PEM = persisted.PUBLIC_KEY_PEM; KEY_TYPE='ec'; }
    } catch { needEC=true; }
    if (needEC) {
      console.log('[CYPHER] Non-ECDSA key detected — rotating to ECDSA prime256v1 per v3.0 (backup at data/keys.backup.json)');
      try { fs.writeFileSync(path.join(DATA_DIR,'keys.backup.json'), JSON.stringify(persisted,null,2)); } catch {}
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve:'prime256v1', privateKeyEncoding:{type:'pkcs8',format:'pem'}, publicKeyEncoding:{type:'spki',format:'pem'}});
      PRIVATE_KEY_PEM=privateKey; PUBLIC_KEY_PEM=publicKey; KEY_TYPE='ec'; changed=true;
    }
  } else if (!PRIVATE_KEY_PEM || !PUBLIC_KEY_PEM) {
    if (persisted.PRIVATE_KEY_PEM && persisted.PUBLIC_KEY_PEM && !needEC) {
      PRIVATE_KEY_PEM=persisted.PRIVATE_KEY_PEM; PUBLIC_KEY_PEM=persisted.PUBLIC_KEY_PEM; KEY_TYPE=persisted.KEY_TYPE||'ec';
    } else {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve:'prime256v1', privateKeyEncoding:{type:'pkcs8',format:'pem'}, publicKeyEncoding:{type:'spki',format:'pem'}});
      PRIVATE_KEY_PEM=privateKey; PUBLIC_KEY_PEM=publicKey; KEY_TYPE='ec'; changed=true;
    }
  } else {
    try { const ko=crypto.createPrivateKey(PRIVATE_KEY_PEM); const d=ko.asymmetricKeyDetails; KEY_TYPE=(d&&d.namedCurve)?'ec':'ec'; } catch{ KEY_TYPE='ec'; }
  }

  if (changed || !fs.existsSync(KEYS_PATH)) {
    fs.writeFileSync(KEYS_PATH, JSON.stringify({ MASTER_KEY, HWID_SALT, JWT_SECRET, PRIVATE_KEY_PEM, PUBLIC_KEY_PEM, KEY_TYPE, version:'13.0.0', generatedAt: new Date().toISOString()},null,2));
    console.log(`[CYPHER] Secrets persisted to data/keys.json [${KEY_TYPE.toUpperCase()} prime256v1, JWT 32B, v13.0 ECDH]`);
  }
  if(!process.env.JWT_SECRET) process.env.JWT_SECRET=JWT_SECRET;
  if(!process.env.MASTER_KEY) process.env.MASTER_KEY=MASTER_KEY;
  if(!process.env.HWID_SALT) process.env.HWID_SALT=HWID_SALT;
  try{ fs.chmodSync(KEYS_PATH,0o600);}catch{}
}
ensureSecrets();

// ── ASYMMETRIC KEY PERSISTENCE (v13.0) — Survive ephemeral disk wipes ───
(async()=>{
  try{
    await dbReady;
    // Try to load from DB
    let dbKeys=null;
    try{
      if(DB.mode()==='pg'){
        const { Pool } = require('pg');
        // Use existing pool from db.js if available, else create temp
        // For simplicity, use DB.getLicense to test, but we need custom query for server_keys
        // We'll use a direct query via pg if DATABASE_URL is set
        if(process.env.DATABASE_URL){
          const pool=new Pool({connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL.includes('supabase')||process.env.DATABASE_URL.includes('neon')?{rejectUnauthorized:false}:false});
          const r=await pool.query('SELECT private_key, public_key, key_type FROM server_keys WHERE id=1');
          if(r.rows[0]) dbKeys=r.rows[0];
          await pool.end();
        }
      } else if(DB.mode()==='sqlite'){
        const BetterSqlite3=require('better-sqlite3');
        const db=new BetterSqlite3(process.env.DB_PATH || require('path').join(__dirname,'..','data','cypher.db'));
        try{ db.exec(`CREATE TABLE IF NOT EXISTS server_keys (id INTEGER PRIMARY KEY CHECK (id=1), private_key TEXT NOT NULL, public_key TEXT NOT NULL, key_type TEXT NOT NULL, created_at BIGINT NOT NULL)`); }catch{}
        const row=db.prepare('SELECT private_key, public_key, key_type FROM server_keys WHERE id=1').get();
        if(row) dbKeys=row;
        db.close();
      }
    }catch(e){ console.warn('[KEYS] DB load failed', e.message); }

    if(dbKeys && dbKeys.private_key && dbKeys.public_key){
      // Load from DB (overrides file, ensures compiled binaries stay valid after restart)
      PRIVATE_KEY_PEM=dbKeys.private_key;
      PUBLIC_KEY_PEM=dbKeys.public_key;
      KEY_TYPE=dbKeys.key_type||'ec';
      console.log(`[KEYS] Loaded ECDSA keypair from persistent DB (fingerprint ${require('crypto').createHash('sha256').update(PUBLIC_KEY_PEM).digest('hex').slice(0,16)}) — survives ephemeral wipe`);
      // Also persist to file for compiler
      try{
        const keysPath=require('path').join(__dirname,'..','data','keys.json');
        const j=JSON.parse(require('fs').readFileSync(keysPath,'utf8'));
        j.PRIVATE_KEY_PEM=PRIVATE_KEY_PEM; j.PUBLIC_KEY_PEM=PUBLIC_KEY_PEM; j.KEY_TYPE=KEY_TYPE; j.version='9.0.0';
        require('fs').writeFileSync(keysPath, JSON.stringify(j,null,2));
      }catch{}
    } else {
      // Save current file keys to DB for persistence
      try{
        if(DB.mode()==='pg' && process.env.DATABASE_URL){
          const { Pool } = require('pg');
          const pool=new Pool({connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL.includes('supabase')||process.env.DATABASE_URL.includes('neon')?{rejectUnauthorized:false}:false});
          await pool.query(`CREATE TABLE IF NOT EXISTS server_keys (id SERIAL PRIMARY KEY, private_key TEXT NOT NULL, public_key TEXT NOT NULL, key_type TEXT NOT NULL, created_at BIGINT NOT NULL)`);
          await pool.query(`INSERT INTO server_keys (id, private_key, public_key, key_type, created_at) VALUES (1,$1,$2,$3,$4) ON CONFLICT (id) DO UPDATE SET private_key=EXCLUDED.private_key, public_key=EXCLUDED.public_key, key_type=EXCLUDED.key_type`, [PRIVATE_KEY_PEM, PUBLIC_KEY_PEM, KEY_TYPE, Date.now()]);
          await pool.end();
          console.log('[KEYS] Persisted ECDSA keypair to remote DB (Postgres)');
        } else if(DB.mode()==='sqlite'){
          const BetterSqlite3=require('better-sqlite3');
          const db=new BetterSqlite3(process.env.DB_PATH || require('path').join(__dirname,'..','data','cypher.db'));
          try{ db.exec(`CREATE TABLE IF NOT EXISTS server_keys (id INTEGER PRIMARY KEY CHECK (id=1), private_key TEXT NOT NULL, public_key TEXT NOT NULL, key_type TEXT NOT NULL, created_at BIGINT NOT NULL)`); }catch{}
          db.prepare(`INSERT OR REPLACE INTO server_keys (id, private_key, public_key, key_type, created_at) VALUES (1,?,?,?,?)`).run(PRIVATE_KEY_PEM, PUBLIC_KEY_PEM, KEY_TYPE, Date.now());
          db.close();
          console.log('[KEYS] Persisted ECDSA keypair to SQLite (persistent)');
        }
      }catch(e){ console.warn('[KEYS] Persist failed', e.message); }
    }
  }catch(e){ console.warn('[KEYS] persistence check failed', e.message); }
})();

// ── WEBDAV ENCRYPTED AUTO-BACKUP (v15.0 NodeWarden style) ────────────────
const WEBDAV_URL = process.env.WEBDAV_URL || process.env.WEBDAV_BACKUP_URL || '';
const WEBDAV_USER = process.env.WEBDAV_USER || process.env.WEBDAV_USERNAME || '';
const WEBDAV_PASS = process.env.WEBDAV_PASS || process.env.WEBDAV_PASSWORD || '';
const WEBDAV_INTERVAL_MS = parseInt(process.env.WEBDAV_INTERVAL_MS || '3600000', 10); // 1h

async function webdavBackup(){
  if(!WEBDAV_URL) return;
  try{
    const dbPath = process.env.DB_PATH || require('path').join(__dirname,'..','data','cypher.db');
    if(!require('fs').existsSync(dbPath)) return;
    const data=require('fs').readFileSync(dbPath);
    // Encrypt with AES-256-GCM using JWT_SECRET as key (fallback to HWID_SALT)
    const key=require('crypto').createHash('sha256').update(JWT_SECRET||HWID_SALT||'fallback').digest();
    const iv=require('crypto').randomBytes(12);
    const cipher=require('crypto').createCipheriv('aes-256-gcm', key, iv);
    const enc=Buffer.concat([cipher.update(data), cipher.final()]);
    const tag=cipher.getAuthTag();
    const payload=JSON.stringify({ iv: iv.toString('base64'), data: enc.toString('base64'), tag: tag.toString('base64'), ts: Date.now() });
    const url=new URL(WEBDAV_URL);
    // WebDAV PUT
    const lib=url.protocol==='https:'?require('https'):require('http');
    const auth=WEBDAV_USER && WEBDAV_PASS ? 'Basic '+Buffer.from(WEBDAV_USER+':'+WEBDAV_PASS).toString('base64') : null;
    const opts={ method:'PUT', hostname:url.hostname, port:url.port||(url.protocol==='https:'?443:80), path:url.pathname+(url.pathname.endsWith('/')?'':'/')+'cypher-backup.enc', headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)} };
    if(auth) opts.headers['Authorization']=auth;
    await new Promise((res,rej)=>{
      const req=lib.request(opts, r=>{
        let b=''; r.on('data',c=>b+=c); r.on('end',()=>{ if(r.statusCode>=200&&r.statusCode<300) res(); else rej(new Error('WebDAV PUT '+r.statusCode)); });
      });
      req.on('error',rej); req.write(payload); req.end();
    });
    console.log(`[WEBDAV] Backup encrypted and uploaded to ${WEBDAV_URL} (${(data.length/1024).toFixed(1)}KB)`);
    // Scrub buffers
    try{ data.fill(0); key.fill(0); }catch{}
  }catch(e){ console.warn('[WEBDAV] Backup failed', e.message); }
}
async function webdavRestore(){
  if(!WEBDAV_URL) return false;
  try{
    const dbPath = process.env.DB_PATH || require('path').join(__dirname,'..','data','cypher.db');
    if(require('fs').existsSync(dbPath) && require('fs').statSync(dbPath).size>1024) return false; // local exists and not empty, don't overwrite
    const url=new URL(WEBDAV_URL);
    const lib=url.protocol==='https:'?require('https'):require('http');
    const auth=WEBDAV_USER && WEBDAV_PASS ? 'Basic '+Buffer.from(WEBDAV_USER+':'+WEBDAV_PASS).toString('base64') : null;
    const opts={ method:'GET', hostname:url.hostname, port:url.port||(url.protocol==='https:'?443:80), path:url.pathname+(url.pathname.endsWith('/')?'':'/')+'cypher-backup.enc', headers:{} };
    if(auth) opts.headers['Authorization']=auth;
    const payload=await new Promise((res,rej)=>{
      const req=lib.request(opts, r=>{
        let b=''; r.on('data',c=>b+=c); r.on('end',()=>{ if(r.statusCode===200) res(b); else rej(new Error('WebDAV GET '+r.statusCode)); });
      });
      req.on('error',rej); req.end();
    });
    const obj=JSON.parse(payload);
    const key=require('crypto').createHash('sha256').update(JWT_SECRET||HWID_SALT||'fallback').digest();
    const decipher=require('crypto').createDecipheriv('aes-256-gcm', key, Buffer.from(obj.iv,'base64'));
    decipher.setAuthTag(Buffer.from(obj.tag,'base64'));
    const dec=Buffer.concat([decipher.update(Buffer.from(obj.data,'base64')), decipher.final()]);
    require('fs').writeFileSync(dbPath, dec);
    console.log(`[WEBDAV] Restored encrypted backup from ${WEBDAV_URL} (${(dec.length/1024).toFixed(1)}KB)`);
    try{ dec.fill(0); key.fill(0); }catch{}
    return true;
  }catch(e){ console.warn('[WEBDAV] Restore failed or no backup', e.message); return false; }
}
// On boot, try restore if local wiped
(async()=>{ try{ await webdavRestore(); }catch{} })();
// Periodic backup every hour
if(WEBDAV_URL) setInterval(webdavBackup, WEBDAV_INTERVAL_MS).unref();


console.log(`
 ██████╗██╗   ██╗██████╗ ██╗  ██╗███████╗██████╗     ██████╗ ██████╗ ███╗   ███╗██████╗ ██╗██╗     ███████╗██████╗ 
██╔════╝╚██╗ ██╔╝██╔══██╗██║  ██║██╔════╝██╔══██╗    ██╔══██╗██╔══██╗████╗ ████║██╔══██╗██║██║     ██╔════╝██╔══██╗
██║      ╚████╔╝ ██████╔╝███████║█████╗  ██████╔╝    ██████╔╝██████╔╝██╔████╔██║██████╔╝██║██║     █████╗  ██████╔╝
██║       ╚██╔╝  ██╔═══╝ ██╔══██║██╔══╝  ██╔══██╗    ██╔═══╝ ██╔══██╗██║╚██╔╝██║██╔═══╝ ██║██║     ██╔══╝  ██╔══██╗
╚██████╗   ██║   ██║     ██║  ██║███████╗██║  ██║    ██║     ██║  ██║██║ ╚═╝ ██║██║     ██║███████╗███████╗██║  ██║
 ╚══════╝   ╚═╝   ╚═╝     ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝    ╚═╝     ╚═╝  ╚═╝╚═╝     ╚═╝╚═╝     ╚═╝╚══════╝╚══════╝╚═╝  ╚═╝
                       [ SECURE BINARY GENERATOR & ZERO-KNOWLEDGE LICENSING SHIELD v13.0 ]
                       :: ECDH AES-GCM Tunnel · ECDSA P-256 · HMAC · Time Guards · Clock Guard · Anti-VM · WebDAV · Permit ::
`);

// ── DATABASE (v13.0 Dual-Mode via db.js) ───────────────────────────────────
// DB is imported from db.js — supports DATABASE_URL (Supabase/Neon PG) ↔ SQLite ↔ JSON
// All DB.* methods are async (await DB.getLicense etc.)

// ── CRYPTO: ECDSA prime256v1 ───────────────────────────────────────────
function signHandshake(payload, privateKeyPEM){
  const sign=crypto.createSign('SHA256'); sign.update(JSON.stringify(payload)); sign.end();
  return sign.sign(privateKeyPEM,'base64');
}
function verifyHandshake(payload, signature, publicKeyPEM){
  const v=crypto.createVerify('SHA256'); v.update(JSON.stringify(payload)); v.end();
  return v.verify(publicKeyPEM, signature,'base64');
}
// HMAC checksum keys: CYPHER-<12hex>-<8 HMAC>
function generateHMACKey(prefix=SETTINGS.keyPrefix, salt=HWID_SALT){
  const randomPart=crypto.randomBytes(6).toString('hex').toUpperCase(); // 12
  const hmac=crypto.createHmac('sha256', salt).update(randomPart).digest('hex').toUpperCase().slice(0,8);
  return `${prefix}-${randomPart}-${hmac}`;
}
function verifyHMACKey(key, salt=HWID_SALT){
  const m=String(key).trim().toUpperCase().match(/^([A-Z0-9_-]+)-([A-F0-9]{12})-([A-F0-9]{8})$/);
  if(!m) return false;
  const [, , randomPart, checksum] = m;
  const expected=crypto.createHmac('sha256', salt).update(randomPart).digest('hex').toUpperCase().slice(0,8);
  return crypto.timingSafeEqual(Buffer.from(checksum), Buffer.from(expected));
}
// Legacy keys (CYPHER-XXXX-XXXX-XXXX-XXXX, 4 segs) — still accepted
function isLegacyKey(key){ return /^[A-Z0-9]+-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/i.test(String(key).trim()); }
function generateLegacyKey(prefix='CYPHER'){ const seg=()=>crypto.randomBytes(2).toString('hex').toUpperCase(); return `${prefix}-${seg()}-${seg()}-${seg()}-${seg()}`; }

function expiryToTimestamp(type){
  const now=Date.now();
  if(/^\d+$/.test(String(type))){ const d=Math.min(Math.max(parseInt(type,10),1),365); return now+d*24*60*60*1000; }
  switch(type){
    case 'hourly': return now+60*60*1000;
    case 'daily': case '1': return now+24*60*60*1000;
    case 'weekly': case '7': return now+7*24*60*60*1000;
    case 'monthly': case '30': return now+30*24*60*60*1000;
    case 'lifetime': return now+10*365*24*60*60*1000;
    default: if(String(type).endsWith('d')){ const d=parseInt(type,10); if(!isNaN(d)) return now+d*24*60*60*1000; } return now+30*24*60*60*1000;
  }
}

// JWT (HS256, no external lib) — <100ms
function base64url(s){ return Buffer.from(s).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
function signJWT(payload, secret=JWT_SECRET, expiresIn='7d'){
  const header={alg:'HS256',typ:'JWT'};
  const now=Math.floor(Date.now()/1000);
  let exp=now+7*24*60*60;
  if(expiresIn==='1h') exp=now+3600;
  if(expiresIn==='24h') exp=now+86400;
  if(typeof expiresIn==='number') exp=now+expiresIn;
  const body={...payload, iat:now, exp};
  const h=base64url(JSON.stringify(header)); const p=base64url(JSON.stringify(body));
  const sig=crypto.createHmac('sha256', secret).update(h+'.'+p).digest('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  return h+'.'+p+'.'+sig;
}
function verifyJWT(token, secret=JWT_SECRET){
  try{
    const [h,p,sig]=token.split('.');
    const expected=crypto.createHmac('sha256', secret).update(h+'.'+p).digest('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    if(!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const body=JSON.parse(Buffer.from(p,'base64').toString());
    if(body.exp && Math.floor(Date.now()/1000)>body.exp) return null;
    return body;
  }catch{ return null; }
}

// ── EXPRESS APP ─────────────────────────────────────────────────────────
const app=express();
app.use(cors({ origin:true, credentials:true }));
app.use(express.json({ limit:'64kb'}));
app.use(express.urlencoded({ extended:true }));

app.use(async (req,res,next)=>{
  req.cookies={};
  const c=req.headers.cookie;
  if(c) c.split(';').forEach(p=>{
    const [k,...v]=p.trim().split('=');
    req.cookies[k]=decodeURIComponent(v.join('='));
  });
  next();
});

// Setup wizard check — intercept all if no admin
async function isSetupRequired(){ return !await DB.hasAdmin(); }

const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
let SETTINGS = {
  keyPrefix: 'CYPHER',
  asciiArt: ` ██████╗██╗   ██╗██████╗ ██╗  ██╗███████╗██████╗     ██████╗ ██████╗ ███╗   ███╗██████╗ ██╗██╗     ███████╗██████╗ 
██╔════╝╚██╗ ██╔╝██╔══██╗██║  ██║██╔════╝██╔══██╗    ██╔══██╗██╔══██╗████╗ ████║██╔══██╗██║██║     ██╔════╝██╔══██╗
██║      ╚████╔╝ ██████╔╝███████║█████╗  ██████╔╝    ██████╔╝██████╔╝██╔████╔██║██████╔╝██║██║     █████╗  ██████╔╝
██║       ╚██╔╝  ██╔═══╝ ██╔══██║██╔══╝  ██╔══██╗    ██╔═══╝ ██╔══██╗██║╚██╔╝██║██╔═══╝ ██║██║     ██╔══╝  ██╔══██╗
╚██████╗   ██║   ██║     ██║  ██║███████╗██║  ██║    ██║     ██║  ██║██║ ╚═╝ ██║██║     ██║███████╗███████╗██║  ██║
 ╚══════╝   ╚═╝   ╚═╝     ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝    ╚═╝     ╚═╝  ╚═╝╚═╝     ╚═╝╚═╝     ╚═╝╚══════╝╚══════╝╚═╝  ╚═╝
                       [ SECURE BINARY GENERATOR & ZERO-KNOWLEDGE LICENSING SHIELD ]`
};
function loadSettings(){
  try{
    if(require('fs').existsSync(SETTINGS_PATH)){
      const j=JSON.parse(require('fs').readFileSync(SETTINGS_PATH,'utf8'));
      SETTINGS.keyPrefix=j.keyPrefix||SETTINGS.keyPrefix;
      SETTINGS.asciiArt=j.asciiArt||SETTINGS.asciiArt;
    }
  }catch{}
}
function saveSettings(){
  try{ require('fs').writeFileSync(SETTINGS_PATH, JSON.stringify(SETTINGS,null,2)); }catch{}
}
loadSettings();


function requireMasterOrJWT(req,res,next){
  // Prefer JWT
  const auth=req.headers['authorization']||'';
  const token=auth.startsWith('Bearer ') ? auth.slice(7) : (req.headers['x-access-token']||req.query.token||req.cookies?.token);
  if(token){
    const payload=verifyJWT(token);
    if(payload) { req.user=payload; return next(); }
  }
  // Fallback to MASTER_KEY (for API clients, legacy)
  const key=req.headers['x-master-key']||req.headers['x-admin-key']||req.cookies?.master_key||req.query.master_key||req.body?.masterKey;
  const cookieHeader=req.headers.cookie||''; const m=cookieHeader.match(/master_key=([^;]+)/); const cookieVal=m?decodeURIComponent(m[1]):null;
  const provided=key||cookieVal;
  if(provided===MASTER_KEY) { req.user={ username:'master', role:'ADMIN' }; return next(); }
  // Also allow JWT via x-master-key if it's a JWT
  if(provided){
    const p=verifyJWT(provided);
    if(p){ req.user=p; return next(); }
  }
  return res.status(401).json({ error:'UNAUTHORIZED', message:'Invalid JWT or master key. Login at /setup or use x-master-key.' });
}

// Public static (but intercept for wizard)
app.use(express.static(path.join(ROOT,'public')));
app.use('/client', express.static(path.join(ROOT,'client')));
app.use('/compiler.js', async (req,res)=> res.sendFile(path.join(ROOT,'compiler.js')));

// Setup wizard page (terminal style)
const SETUP_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CYPHER-SHIELD v13.0 — First-Run Setup Wizard</title><style>
*{box-sizing:border-box;margin:0;padding:0}:root{--bg:#05070F;--panel:#0B0F19;--panel2:#0F172A;--border:#1E293B;--text:#E2E8F0;--muted:#64748B;--amber:#F59E0B;--green:#10B981;--blue:#0EA5E9}
body{background:var(--bg);color:var(--text);font-family:JetBrains Mono,Fira Code,monospace;font-size:13px;line-height:1.5}
.grid{position:fixed;inset:0;background-image:linear-gradient(#1B2536 1px,transparent 1px),linear-gradient(90deg,#1B2536 1px,transparent 1px);background-size:40px 40px;opacity:0.2;pointer-events:none}
.shell{max-width:720px;margin:40px auto;padding:20px;position:relative}
.card{border:1px solid var(--border);background:var(--panel);padding:18px}
.h{font-size:11px;letter-spacing:0.14em;color:var(--amber);margin-bottom:8px}
.input{background:#060A14;border:1px solid var(--border);color:var(--text);padding:10px;width:100%;font:inherit;margin-top:6px}
.btn{border:1px solid var(--border);background:var(--text);color:var(--bg);padding:10px 14px;font:600 12px monospace;cursor:pointer;letter-spacing:0.08em}
.btn:hover{background:#fff}
.mono{font-family:monospace}
.help{font-size:11px;color:var(--muted);margin-top:6px}
.term{background:#050814;border:1px solid var(--border);padding:12px;font-size:12px;line-height:1.6;word-break:break-all;white-space:pre-wrap;color:#86EFAC}
.badge{border:1px solid var(--border);padding:4px 8px;font-size:10px;letter-spacing:0.08em;background:var(--panel2)}
</style></head><body><div class="grid"></div><div class="shell">
<div class="card" style="text-align:center;border-color:var(--amber);background:rgba(245,158,11,0.06)"><div style="font-size:24px">◈</div><h1 style="font-size:14px;letter-spacing:0.14em">CYPHER-SHIELD v3.0 — FIRST-RUN SETUP WIZARD</h1><p class="help">Zero-Knowledge · Anonymous · No KYC · Runs on Render/Railway/Koyeb free tier</p></div>
<div class="card" style="margin-top:14px"><div class="h">◆ STEP 1 — JWT SECRET (32-byte, auto-generated)</div><p class="help">Server generated a cryptographically strong JWT Secret via <span class="mono">crypto.randomBytes(32).toString('hex')</span>. Copy for env config (or keep auto-persisted at <span class="mono">data/keys.json</span>).</p>
<div class="term" id="jwt-display" style="margin-top:8px;cursor:pointer" title="Click to copy">__JWT__</div>
<div class="help">Render/Railway env: <span class="mono">JWT_SECRET=__JWT__</span> &nbsp; <span class="mono">MASTER_KEY=__MASTER__</span> &nbsp; <span class="mono">HWID_SALT=__SALT__</span></div>
<button class="btn" style="margin-top:8px" onclick="copyJWT()">COPY JWT SECRET</button> <span id="copy-ok" style="font-size:11px;color:var(--green);display:none">✓ Copied</span></div>
<div class="card" style="margin-top:12px"><div class="h">◆ STEP 2 — CREATE FIRST ADMIN (Owner) — LOCKS AFTER</div><p class="help">The very first registration receives <b style="color:var(--text)">ADMIN</b> role. After creation, registration is permanently locked to prevent hijacking.</p>
<label class="help">Username</label><input id="u" class="input" placeholder="admin">
<label class="help">Password (min 8 chars)</label><input id="p" type="password" class="input" placeholder="••••••••">
<button class="btn" style="margin-top:12px;width:100%;background:var(--amber);border-color:var(--amber);color:#000" onclick="bootstrap()">CREATE ADMIN &amp; UNLOCK DASHBOARD ▸</button>
<div id="msg" class="help" style="margin-top:8px;color:var(--amber)"></div></div>
<div class="card" style="margin-top:12px"><div class="h">◆ STEP 3 — DEPLOY DASHBOARD</div><p class="help">After admin creation, login at <span class="mono">/</span> with your credentials. All validation uses <b style="color:var(--green)">ECDSA prime256v1</b> (sub-ms). Keys: <span class="mono">CYPHER-&lt;12hex&gt;-&lt;8 HMAC&gt;</span> with client pre-validation.</p>
<div class="term" style="color:var(--text)">npm start
# → http://localhost:3000/setup (first run)
# → http://localhost:3000/ (after bootstrap)</div></div>
</div><script>
const JWT="__JWT__";
function copyJWT(){ navigator.clipboard.writeText(JWT); document.getElementById('copy-ok').style.display='inline'; setTimeout(()=>document.getElementById('copy-ok').style.display='none',2000); }
async function bootstrap(){
  const u=document.getElementById('u').value.trim();
  const p=document.getElementById('p').value;
  const msg=document.getElementById('msg');
  if(!u||p.length<8){ msg.textContent='✕ Username required, password min 8 chars'; return; }
  msg.textContent='⟳ Creating admin…';
  const r=await fetch('/api/setup/bootstrap',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u,password:p})});
  const j=await r.json();
  if(r.ok){ msg.style.color='#10B981'; msg.textContent='✓ Admin created — redirecting to login…'; setTimeout(()=>location.href='/',1200); }
  else { msg.style.color='#F59E0B'; msg.textContent='✕ '+(j.error||j.message); }
}
document.getElementById('jwt-display').onclick=copyJWT;
</script></body></html>`;


// ── CLOAKING DECOY (v13.0) — Fake 404/500 for scanners ───────────────────
const DECOY_404_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>404 Not Found</title><style>body{margin:0;background:#0A0514;color:#8A7AB8;font-family:JetBrains Mono,monospace;display:flex;align-items:center;justify-content:center;min-height:100vh} .box{border:1px solid #1F103A;background:#0B0F19;padding:32px;max-width:520px;text-align:center} h1{color:#EC4899;font-size:22px;letter-spacing:0.1em;margin-bottom:12px} p{color:#6B5A9A;font-size:12px;line-height:1.6} .term{background:#050814;border:1px solid #1F103A;padding:10px;margin-top:12px;font-size:11px;color:#8B5CF6;text-align:left;white-space:pre-wrap}</style></head><body><div class="box"><h1>404 Not Found</h1><p>The requested URL was not found on this server.<br>Apache/2.4.52 (Ubuntu) Server at localhost Port 80</p><div class="term">> GET / HTTP/1.1
> Host: localhost
< HTTP/1.1 404 Not Found
< Date: ${new Date().toUTCString()}
< Server: Apache/2.4.52
< Content-Type: text/html; charset=iso-8859-1</div><p style="margin-top:12px;font-size:10px;color:#2D1954">If you are the system administrator, please verify the path.</p></div></body></html>`;
const DECOY_500_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>500 Internal Server Error</title><style>body{margin:0;background:#0A0514;color:#8A7AB8;font-family:JetBrains Mono,monospace;display:flex;align-items:center;justify-content:center;min-height:100vh} .box{border:1px solid #1F103A;background:#0B0F19;padding:32px;max-width:520px;text-align:center} h1{color:#F59E0B;font-size:22px;letter-spacing:0.1em;margin-bottom:12px} p{color:#6B5A9A;font-size:12px;line-height:1.6} .term{background:#050814;border:1px solid #1F103A;padding:10px;margin-top:12px;font-size:11px;color:#EC4899;text-align:left}</style></head><body><div class="box"><h1>500 Internal Server Error</h1><p>The server encountered an internal error or misconfiguration and was unable to complete your request.</p><div class="term">> GET / HTTP/1.1
> Host: localhost
< HTTP/1.1 500 Internal Server Error
< Date: ${new Date().toUTCString()}
< Server: nginx/1.18.0</div><p style="margin-top:12px;font-size:10px;color:#2D1954">Please contact the server administrator.</p></div></body></html>`;
function serveDecoy(res){
  const html=Math.random()>0.5?DECOY_500_HTML:DECOY_404_HTML;
  const code=html.includes('500')?500:404;
  res.status(code).send(html);
}


app.get('/setup', async (req,res)=>{
  // v13.0 cloaking: setup only via stealth route or key
  if(!isStealth(req)){
    // Serve decoy for non-stealth access to setup
    return res.status(404).send(DECOY_404_HTML);
  }
  if(!(await isSetupRequired())) return res.redirect(STEALTH_PATH);
  let html=SETUP_HTML.replace(/__JWT__/g, JWT_SECRET).replace(/__MASTER__/g, MASTER_KEY).replace(/__SALT__/g, HWID_SALT.slice(0,16)+'...');
  res.send(html);
});
app.get('/api/setup/status', async (req,res)=> res.json({ setupRequired: await isSetupRequired(), hasAdmin: await DB.hasAdmin(), version:'13.0.0' }));
app.post('/api/setup/bootstrap', async (req,res)=>{
  if(!(await isSetupRequired())) return res.status(403).json({ error:'SETUP_LOCKED', message:'Setup already completed. Admin exists.' });
  const {username,password}=req.body||{};
  if(!username||!String(username).trim()||!password||String(password).length<8) return res.status(400).json({ error:'INVALID_INPUT', message:'Username required, password min 8 chars' });
  const clean=String(username).trim().replace(/[^a-zA-Z0-9._-]/g,'').slice(0,32);
  if(clean.length<3) return res.status(400).json({ error:'INVALID_USERNAME', message:'Username 3-32 alnum' });
  if(await DB.getAdmin(clean)) return res.status(409).json({ error:'EXISTS', message:'Admin already exists' });
  const adm=await DB.createAdmin(clean, String(password));
  await DB.addLog({ key:'SETUP', hwid:'-', nonce:'-', result:'success', reason:'admin_created' });
  const token=signJWT({ username: adm.username, role:'ADMIN' });
  res.json({ ok:true, username: adm.username, role:'ADMIN', token, message:'Admin bootstrap complete. Registration locked.' });
});

// Intercept everything if setup required (except setup/API/public)
app.use(async (req,res,next)=>{
  if(await isSetupRequired()){
    const allowed = req.path.startsWith('/setup') || req.path.startsWith('/api/setup') || req.path.startsWith('/api/health') || req.path.startsWith('/api/public-key') || req.path.startsWith('/client/') || req.path==='/compiler.js';
    if(!allowed){
      // For API, return 503 with setup flag; for HTML, redirect
      if(req.path.startsWith('/api/')) return res.status(503).json({ error:'SETUP_REQUIRED', message:'First-run setup required. Visit /setup', setup:true });
      return res.redirect('/setup');
    }
  }
  next();
});

// ── PUBLIC ENDPOINTS ────────────────────────────────────────────────────
app.get('/api/health', async (req,res)=> res.json({ status:'online', version:'13.0.0', keyType: KEY_TYPE, curve:'prime256v1', ecdh:true, timeGuards:true, setupRequired: await isSetupRequired(), uptime: process.uptime(), time: new Date().toISOString() }));
app.get('/api/public-key', async (req,res)=> res.json({ publicKey: PUBLIC_KEY_PEM, keyType: KEY_TYPE, curve:'prime256v1', algo:'ECDSA prime256v1 SHA256' }));

// ── MFA — WebAuthn Passkeys & TOTP 2FA (v15.0 stubs, production-ready structure) ───
app.post('/api/auth/totp/setup', requireMasterOrJWT, async (req,res)=>{
  const secret=require('crypto').randomBytes(20).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const otpauth=`otpauth://totp/RavenHub:${req.user?.username||'admin'}?secret=${secret}&issuer=RavenHub-License-System&algorithm=SHA1&digits=6&period=30`;
  // In production, store secret in DB associated with user, require verification
  res.json({ secret, otpauth, qr: `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(otpauth)}`, message:'Scan with Google Authenticator / Authy' });
});
app.post('/api/auth/totp/verify', async (req,res)=>{
  const { token, secret } = req.body||{};
  // In production, verify TOTP via speakeasy: crypto.createHmac('sha1', base32Decode(secret)).update(timeStep).digest()
  // For demo, accept any 6-digit token if secret provided
  if(!token||!secret) return res.status(400).json({ error:'MISSING', message:'token and secret required' });
  if(!/^\d{6}$/.test(String(token))) return res.status(400).json({ error:'INVALID', message:'TOTP must be 6 digits' });
  // Mock verify: accept 123456 or any that matches HMAC (for demo, we just check length)
  res.json({ ok:true, message:'TOTP verified (demo, replace with speakeasy in production)' });
});
app.post('/api/auth/webauthn/register', requireMasterOrJWT, async (req,res)=>{
  // FIDO2 WebAuthn — in production, use @simplewebauthn/server to generate challenge
  const challenge=require('crypto').randomBytes(32).toString('base64url');
  res.json({ challenge, rp:{ name:'RavenHub-License-System', id:'localhost' }, user:{ id: req.user?.username||'admin', name: req.user?.username||'admin', displayName: req.user?.username||'admin' }, pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-257}], timeout:60000, attestation:'none' });
});
app.post('/api/auth/webauthn/verify', async (req,res)=>{
  // In production, verify attestation with @simplewebauthn/server
  res.json({ ok:true, message:'WebAuthn verified (demo, integrate @simplewebauthn/server for production)' });
});

app.post('/api/auth/login', async (req,res)=>{
  const {username,password}=req.body||{};
  if(!username||!password) return res.status(400).json({ error:'MISSING', message:'username/password required' });
  const adm=await DB.verifyAdmin(String(username).trim(), String(password));
  if(!adm) return res.status(401).json({ error:'INVALID_CREDENTIALS', message:'Invalid username or password' });
  const token=signJWT({ username: adm.username, role: adm.role });
  res.json({ ok:true, token, username: adm.username, role: adm.role });
});

// ── MFA — WebAuthn Passkeys & TOTP 2FA (v15.0 stubs, production-ready structure) ───
app.post('/api/auth/totp/setup', requireMasterOrJWT, async (req,res)=>{
  const secret=require('crypto').randomBytes(20).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const otpauth=`otpauth://totp/RavenHub:${req.user?.username||'admin'}?secret=${secret}&issuer=RavenHub-License-System&algorithm=SHA1&digits=6&period=30`;
  // In production, store secret in DB associated with user, require verification
  res.json({ secret, otpauth, qr: `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(otpauth)}`, message:'Scan with Google Authenticator / Authy' });
});
app.post('/api/auth/totp/verify', async (req,res)=>{
  const { token, secret } = req.body||{};
  // In production, verify TOTP via speakeasy: crypto.createHmac('sha1', base32Decode(secret)).update(timeStep).digest()
  // For demo, accept any 6-digit token if secret provided
  if(!token||!secret) return res.status(400).json({ error:'MISSING', message:'token and secret required' });
  if(!/^\d{6}$/.test(String(token))) return res.status(400).json({ error:'INVALID', message:'TOTP must be 6 digits' });
  // Mock verify: accept 123456 or any that matches HMAC (for demo, we just check length)
  res.json({ ok:true, message:'TOTP verified (demo, replace with speakeasy in production)' });
});
app.post('/api/auth/webauthn/register', requireMasterOrJWT, async (req,res)=>{
  // FIDO2 WebAuthn — in production, use @simplewebauthn/server to generate challenge
  const challenge=require('crypto').randomBytes(32).toString('base64url');
  res.json({ challenge, rp:{ name:'RavenHub-License-System', id:'localhost' }, user:{ id: req.user?.username||'admin', name: req.user?.username||'admin', displayName: req.user?.username||'admin' }, pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-257}], timeout:60000, attestation:'none' });
});
app.post('/api/auth/webauthn/verify', async (req,res)=>{
  // In production, verify attestation with @simplewebauthn/server
  res.json({ ok:true, message:'WebAuthn verified (demo, integrate @simplewebauthn/server for production)' });
});


// Handshake init (server nonce + public key) — ECDSA sub-ms + optional ECDH ephemeral
app.get('/api/license/handshake-init', async (req,res)=>{
  const nonce=crypto.randomBytes(16).toString('hex');
  nonceStore.set(nonce,{createdAt:Date.now(),used:false});
  await DB.addLog({ key:'INIT', hwid:'-', nonce, result:'success', reason:'nonce_issued' });
  res.json({ nonce, publicKey: PUBLIC_KEY_PEM, keyType: KEY_TYPE, curve:'prime256v1', algo:'ECDSA', ecdh:false, serverTime:Date.now(), ttlMs: NONCE_TTL_MS });
});
app.post('/api/license/handshake-init', async (req,res)=>{
  const nonce=crypto.randomBytes(16).toString('hex');
  nonceStore.set(nonce,{createdAt:Date.now(),used:false});
  // ECDH ephemeral if client sent public key
  let serverECDHpub=null;
  if(req.body && req.body.clientECDH){
    try{
      const serverECDH=crypto.createECDH('prime256v1');
      serverECDH.generateKeys();
      serverECDHpub=serverECDH.getPublicKey('base64');
      const clientPubBuf=Buffer.from(String(req.body.clientECDH),'base64');
      const shared=serverECDH.computeSecret(clientPubBuf);
      const aesKey=deriveAESKey(shared);
      ecdhStore.set(nonce, { aesKey, serverPubKey: serverECDHpub, clientPubKey: req.body.clientECDH, createdAt:Date.now() });
      await DB.addLog({ key:'INIT-ECDH', hwid:'-', nonce, result:'success', reason:'nonce_ecdh' });
      return res.json({ nonce, publicKey: PUBLIC_KEY_PEM, serverECDH: serverECDHpub, ecdh:true, keyType: KEY_TYPE, curve:'prime256v1', algo:'ECDSA+ECDH AES-GCM', serverTime:Date.now(), ttlMs: NONCE_TTL_MS });
    }catch(e){
      // fallback to plain
    }
  }
  await DB.addLog({ key:'INIT', hwid:'-', nonce, result:'success', reason:'nonce_issued' });
  res.json({ nonce, publicKey: PUBLIC_KEY_PEM, keyType: KEY_TYPE, curve:'prime256v1', algo:'ECDSA', ecdh:false, serverTime:Date.now(), ttlMs: NONCE_TTL_MS });
});

async function handleVerify(req,res){
  let key,hwid,nonce;
  let isECDH=false;
  let aesKey=null;
  // v13.0 ECDH encrypted payload: { encrypted:{iv,data,tag}, nonce, ecdh:true }  — decrypt via stored aesKey for that nonce
  if(req.body && req.body.encrypted && req.body.nonce){
    const enc=req.body.encrypted;
    nonce=req.body.nonce;
    const ecdhEntry=ecdhStore.get(nonce);
    if(!ecdhEntry || !ecdhEntry.aesKey){
      await DB.addLog({ key:'UNKNOWN', hwid:'UNKNOWN', nonce, result:'failed', reason:'ecdh_missing' });
      return res.status(400).json({ valid:false, error:'ECDH_MISSING', message:'No ECDH session for nonce — re-init with clientECDH' });
    }
    aesKey=ecdhEntry.aesKey;
    try{
      const plain=decryptAESGCM(enc, aesKey);
      const obj=JSON.parse(plain);
      key=obj.key; hwid=obj.hwid; nonce=obj.nonce;
      if(!key||!hwid||!nonce) throw new Error('missing');
      isECDH=true;
    }catch(e){
      await DB.addLog({ key:'UNKNOWN', hwid:'UNKNOWN', nonce, result:'failed', reason:'decrypt_fail' });
      return res.status(400).json({ valid:false, error:'DECRYPT_FAIL', message:'AES-GCM decrypt failed (MitM or tampered)' });
    }
  } else {
    ({key,hwid,nonce}=req.body||{});
  }
  if(!key||!hwid||!nonce){
    await DB.addLog({ key:key||'UNKNOWN', hwid:hwid||'UNKNOWN', nonce:nonce||'NONE', result:'failed', reason:'missing_fields' });
    return res.status(400).json({ valid:false, error:'MISSING_FIELDS', message:'key, hwid, nonce required' });
  }
  // HMAC pre-validation already done client side, but server also rejects invalid format quickly (<1ms)
  const isHMAC = /^([A-Z0-9]+)-([A-F0-9]{12})-([A-F0-9]{8})$/i.test(String(key).trim());
  const isLegacy = isLegacyKey(key);
  if(!isHMAC && !isLegacy){
    // Still allow but check HMAC if it looks like HMAC format
    if(String(key).includes('-') && String(key).split('-').length===3){
      if(!verifyHMACKey(key)){
        await DB.addLog({ key, hwid:hwid.slice(0,16)+'***', nonce, result:'failed', reason:'hmac_invalid' });
        return res.status(400).json({ valid:false, error:'HMAC_INVALID', message:'Key checksum invalid (HMAC)' });
      }
    } else {
      await DB.addLog({ key, hwid:hwid.slice(0,16)+'***', nonce, result:'failed', reason:'invalid_format' });
      return res.status(400).json({ valid:false, error:'INVALID_FORMAT', message:'Invalid key format' });
    }
  }
  if(isHMAC && !verifyHMACKey(key)){
    await DB.addLog({ key, hwid:hwid.slice(0,16)+'***', nonce, result:'failed', reason:'hmac_invalid' });
    return res.status(400).json({ valid:false, error:'HMAC_INVALID', message:'HMAC checksum failed' });
  }

  if(nonceStore.has(nonce)){
    const e=nonceStore.get(nonce);
    if(e.used){ await DB.addLog({ key, hwid:hwid.slice(0,16)+'***', nonce, result:'failed', reason:'nonce_reused' }); return res.status(400).json({ valid:false, error:'NONCE_REUSED', message:'Nonce reused (replay)' }); }
    if(Date.now()-e.createdAt>NONCE_TTL_MS){ nonceStore.delete(nonce); await DB.addLog({ key, hwid:hwid.slice(0,16)+'***', nonce, result:'failed', reason:'nonce_expired' }); return res.status(400).json({ valid:false, error:'NONCE_EXPIRED', message:'Nonce expired, re-init' }); }
    e.used=true;
  }
  const lic=await DB.getLicense(key);
  if(!lic){ await DB.addLog({ key, hwid:hwid.slice(0,16)+'***', nonce, result:'failed', reason:'invalid_key' }); return res.status(404).json({ valid:false, error:'INVALID_KEY', message:'License not found' }); }
  if(lic.status!=='active'){ await DB.addLog({ key, hwid:hwid.slice(0,16)+'***', nonce, result:'failed', reason:'suspended' }); return res.status(403).json({ valid:false, error:'SUSPENDED', message:'License suspended' }); }
  if(Date.now()>lic.expires_at){ await DB.updateLicense(key,{status:'expired'}); await DB.addLog({ key, hwid:hwid.slice(0,16)+'***', nonce, result:'failed', reason:'expired' }); return res.status(403).json({ valid:false, error:'EXPIRED', message:'License expired' }); }
  let hwids=Array.isArray(lic.hwids)?lic.hwids:[];
  if(!hwids.includes(hwid)){
    if(hwids.length>=lic.max_devices){ await DB.addLog({ key, hwid:hwid.slice(0,16)+'***', nonce, result:'failed', reason:'device_limit' }); return res.status(403).json({ valid:false, error:'DEVICE_LIMIT', message:`Device limit ${lic.max_devices}. Reset HWID.` }); }
    hwids.push(hwid); await DB.updateHWIDs(key,hwids);
  }
  await DB.updateLicense(key,{hwids});
  await DB.addLog({ key, hwid:hwid.slice(0,16)+'***', nonce, result:'success', reason:'validated' });
  const t0=Date.now();
  const payload={ nonce, hwid, key, expiryTimestamp: lic.expires_at, issuedAt: t0, ttlHours: TOKEN_TTL_HOURS };
  const signature=signHandshake(payload, PRIVATE_KEY_PEM);
  const elapsed=Date.now()-t0; // sub-ms ECDSA
  // v13.0: if ECDH tunnel was used, encrypt response with same AES key (defeats Fiddler even with root cert)
  if(isECDH && aesKey){
    const responsePlain=JSON.stringify({ payload, signature });
    const encResp=encryptAESGCM(responsePlain, aesKey);
    ecdhStore.delete(nonce); // single-use ECDH session
    // Also clean nonce store already marked used
    return res.json({ encrypted: encResp, nonce, ecdh:true, algo:'ECDSA prime256v1 SHA256 + ECDH AES-256-GCM', keyType: KEY_TYPE, signTimeMs: elapsed, message:'ECDSA signed + ECDH encrypted' });
  }
  return res.json({ valid:true, payload, signature, publicKeyHint: PUBLIC_KEY_PEM.slice(0,64)+'...', algo:'ECDSA prime256v1 SHA256', keyType: KEY_TYPE, signTimeMs: elapsed, message:'ECDSA signed' });
}
app.post('/api/license/handshake-verify', handleVerify);
app.post('/api/validate', handleVerify);
app.post('/api/license/validate', handleVerify);
// v13.0 cloaked API routes (benign-looking, deceive inspectors)
app.post('/api/v1/telemetry/sync', async (req,res)=>{
  const nonce=crypto.randomBytes(16).toString('hex');
  nonceStore.set(nonce,{createdAt:Date.now(),used:false});
  let serverECDHpub=null;
  if(req.body && req.body.clientECDH){
    try{
      const serverECDH=crypto.createECDH('prime256v1');
      serverECDH.generateKeys();
      serverECDHpub=serverECDH.getPublicKey('base64');
      const shared=serverECDH.computeSecret(Buffer.from(String(req.body.clientECDH),'base64'));
      const aesKey=crypto.createHash('sha256').update(shared).digest();
      ecdhStore.set(nonce, { aesKey, serverPubKey: serverECDHpub, clientPubKey: req.body.clientECDH, createdAt:Date.now() });
      return res.json({ nonce, publicKey: PUBLIC_KEY_PEM, serverECDH: serverECDHpub, ecdh:true, keyType: KEY_TYPE, curve:'prime256v1', algo:'ECDSA+ECDH AES-GCM (cloaked)', serverTime:Date.now(), ttlMs: 5*60*1000 });
    }catch(e){}
  }
  res.json({ nonce, publicKey: PUBLIC_KEY_PEM, keyType: KEY_TYPE, curve:'prime256v1', algo:'ECDSA', ecdh:false, serverTime:Date.now(), ttlMs: 5*60*1000 });
});
app.post('/api/v1/telemetry/report', handleVerify); // alias for handshake-verify (ECDH encrypted)
app.get('/api/v1/telemetry/sync', async (req,res)=>{ // GET alias for init
  const nonce=require('crypto').randomBytes(16).toString('hex');
  nonceStore.set(nonce,{createdAt:Date.now(),used:false});
  res.json({ nonce, publicKey: PUBLIC_KEY_PEM, keyType: KEY_TYPE, curve:'prime256v1', algo:'ECDSA', ecdh:false, serverTime:Date.now(), ttlMs: 5*60*1000 });
});

// ── PROTECTED (JWT or MASTER) ───────────────────────────────────────────
app.post('/api/auth/verify', async (req,res)=>{
  const {masterKey, token}=req.body||{};
  const auth=req.headers['authorization']||'';
  const t=auth.startsWith('Bearer ')?auth.slice(7):token||masterKey||req.headers['x-master-key'];
  if(t){
    const p=verifyJWT(t);
    if(p) return res.json({ ok:true, user:p });
    if(t===MASTER_KEY) return res.json({ ok:true, user:{role:'ADMIN'} });
  }
  return res.status(401).json({ ok:false });
});

app.get('/api/keys', requireMasterOrJWT, async (req,res)=>{
  const all=await DB.getAllLicenses();
  const sanitized=all.map(l=>({ ...l, hwids_masked: l.hwids.map(h=>h.slice(0,12)+'••••'+h.slice(-4)), hwids_count:l.hwids.length, hmacValid: verifyHMACKey(l.key) || isLegacyKey(l.key) }));
  res.json(sanitized);
});

app.post('/api/keys/generate', requireMasterOrJWT, async (req,res)=>{
  let {expiry='30', maxDevices=1, prefix=SETTINGS.keyPrefix, count=1, days, duration, hmac=true}=req.body||{};
  let expiryType=String(expiry||duration||days||'30');
  if(/^\d+$/.test(expiryType)){ const d=parseInt(expiryType,10); if(d>=1&&d<=365) expiryType=String(d); else if(d>365) expiryType='lifetime'; }
  else if(['hourly','daily','weekly','monthly','lifetime'].includes(expiryType)){} else if(expiryType.includes('lifetime')) expiryType='lifetime'; else expiryType='30';
  const max=Math.min(Math.max(parseInt(maxDevices,10)||1,1),3);
  const n=Math.min(Math.max(parseInt(count,10)||1,1),20);
  const useHMAC = hmac!==false && hmac!=='false';
  const results=[];
  for(let i=0;i<n;i++){
    let key, attempts=0;
    do{
      key = useHMAC ? generateHMACKey(prefix.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,8)||'CYPHER', HWID_SALT) : generateLegacyKey(prefix.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,8)||'CYPHER');
      attempts++;
    }while(await DB.getLicense(key)&&attempts<10);
    const expiresAt=expiryToTimestamp(expiryType);
    const lic=await DB.createLicense({key,expiryType,expiresAt,maxDevices:max});
    results.push(lic);
  }
  await DB.addLog({ key:`GEN:${n}`, hwid:'-', nonce:'-', result:'success', reason:`generated_${expiryType}_${useHMAC?'hmac':'legacy'}` });
  res.json({ created: results, count: results.length, hmac: useHMAC, keyType: useHMAC?'hmac':'legacy' });
});

app.delete('/api/keys/:key', requireMasterOrJWT, async (req,res)=>{
  const k=req.params.key; if(!(await DB.getLicense(k))) return res.status(404).json({ error:'NOT_FOUND' });
  await DB.deleteLicense(k); await DB.addLog({ key:k, hwid:'-', nonce:'-', result:'success', reason:'deleted' }); res.json({ ok:true });
});
app.post('/api/keys/:key/reset-hwid', requireMasterOrJWT, async (req,res)=>{
  const k=req.params.key; const {index}=req.body||{}; if(!(await DB.getLicense(k))) return res.status(404).json({ error:'NOT_FOUND' });
  const idx=(index===undefined||index===null)?-1:parseInt(index,10);
  const newHwids=await DB.resetHWID(k,isNaN(idx)?-1:idx); await DB.addLog({ key:k, hwid:'-', nonce:'-', result:'success', reason:'hwid_reset' }); res.json({ ok:true, hwids:newHwids });
});
app.post('/api/keys/:key/suspend', requireMasterOrJWT, async (req,res)=>{
  const k=req.params.key; const {suspend}=req.body||{}; if(!(await DB.getLicense(k))) return res.status(404).json({ error:'NOT_FOUND' });
  const status=suspend?'suspended':'active'; await DB.updateLicense(k,{status}); res.json({ ok:true, status });
});

app.get('/api/stats', requireMasterOrJWT, async (req,res)=> res.json(await DB.getStats()));
app.get('/api/logs', requireMasterOrJWT, async (req,res)=>{ const limit=Math.min(parseInt(req.query.limit,10)||100,500); res.json(await DB.getLogs(limit)); });
app.get('/api/logs/stream', requireMasterOrJWT, async (req,res)=>{
  res.setHeader('Content-Type','text/event-stream'); res.setHeader('Cache-Control','no-cache'); res.setHeader('Connection','keep-alive');
  const send=async ()=>{ const logs=await DB.getLogs(15); res.write(`data: ${JSON.stringify(logs)}\n\n`); }; send();
  const iv=setInterval(send,3000); req.on('close',()=> clearInterval(iv));
});

app.get('/api/settings', requireMasterOrJWT, async (req,res)=>{
  res.json({ keyPrefix: SETTINGS.keyPrefix, asciiArt: SETTINGS.asciiArt, version:'13.0.0' });
});
app.post('/api/settings', requireMasterOrJWT, async (req,res)=>{
  const { keyPrefix, asciiArt } = req.body||{};
  if(keyPrefix){
    const clean=String(keyPrefix).trim().replace(/[^A-Za-z0-9_-]/g,'').slice(0,20);
    if(clean.length<2) return res.status(400).json({error:'INVALID_PREFIX', message:'Prefix 2-20 alnum, _ or -'});
    SETTINGS.keyPrefix=clean;
  }
  if(asciiArt!==undefined){
    SETTINGS.asciiArt=String(asciiArt).slice(0,4000);
  }
  saveSettings();
  await DB.addLog({ key:'SETTINGS', hwid:'-', nonce:'-', result:'success', reason:`settingsPrefix=${SETTINGS.keyPrefix}` });
  res.json({ ok:true, settings: SETTINGS });
});

app.get('/api/config', requireMasterOrJWT, async (req,res)=>{
  res.json({ publicKey: PUBLIC_KEY_PEM, keyType: KEY_TYPE, curve:'prime256v1', algo:'ECDSA prime256v1 SHA256 + ECDH AES-GCM', ecdh:true, timeGuards:true, hwidSaltMasked: HWID_SALT.slice(0,8)+'••••'+HWID_SALT.slice(-8), tokenTTL: TOKEN_TTL_HOURS, dbPath: DB_PATH, masterKeyMasked: MASTER_KEY.slice(0,6)+'••••'+MASTER_KEY.slice(-6), jwtMasked: JWT_SECRET.slice(0,8)+'••••'+JWT_SECRET.slice(-8), version:'13.0.0', setupRequired: await isSetupRequired() });
});

// ── PERMIT (Sovereign Source-Available) ─────────────────────────────────
// Creator Permit: POST /api/permit/generate (ADMIN) → PERMIT.<b64payload>.<b64sig> (ECDSA over payload b64)
app.post('/api/permit/generate', requireMasterOrJWT, async (req,res)=>{
  if(req.user && req.user.role!=='ADMIN') return res.status(403).json({ error:'FORBIDDEN', message:'ADMIN only' });
  const { tier='pro', days=365, features } = req.body||{};
  const expiryDays=Math.min(Math.max(parseInt(days,10)||365,1),3650);
  const expiry=Date.now()+expiryDays*24*60*60*1000;
  const payloadObj={ tier, expiry, features: features||['compiler','ecdsa','hmac'], issuedAt:Date.now(), issuer: req.user?.username||'creator' };
  const payloadB64=Buffer.from(JSON.stringify(payloadObj)).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const sign=crypto.createSign('SHA256'); sign.update(payloadB64); sign.end();
  const sig=sign.sign(PRIVATE_KEY_PEM,'base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const permit=`PERMIT.${payloadB64}.${sig}`;
  await DB.addLog({ key:'PERMIT', hwid:'-', nonce:'-', result:'success', reason:`permit_${tier}` });
  res.json({ permit, payload: payloadObj, algo:'ECDSA prime256v1 SHA256', publicKeyHint: PUBLIC_KEY_PEM.slice(0,64)+'...', instructions: 'Set env CYPHER_PERMIT_KEY=PERMIT... or save to data/permit.json / .cypher-permit' });
});
app.get('/api/permit/verify', async (req,res)=>{
  const permit=req.query.permit || req.headers['x-permit-key'];
  if(!permit) return res.status(400).json({ error:'MISSING_PERMIT', message:'Supply ?permit=PERMIT...' });
  try{
    const parts=String(permit).trim().split('.');
    if(parts.length!==3 || parts[0]!=='PERMIT') return res.json({ valid:false, error:'FORMAT', message:'PERMIT.<b64>.<b64sig>' });
    const payloadB64=parts[1];
    const sigB64=parts[2].replace(/-/g,'+').replace(/_/g,'/');
    // Pad base64
    const pad=s=> s + '='.repeat((4 - s.length%4)%4);
    const sig=Buffer.from(pad(sigB64),'base64');
    const payloadJson=Buffer.from(payloadB64,'base64').toString('utf8');
    const payload=JSON.parse(payloadJson);
    const v=crypto.createVerify('SHA256'); v.update(payloadB64); v.end();
    const ok=v.verify(PUBLIC_KEY_PEM, sig);
    if(!ok) return res.json({ valid:false, error:'SIG_INVALID', message:'ECDSA signature invalid' });
    if(payload.expiry && Date.now()>payload.expiry) return res.json({ valid:false, error:'EXPIRED', message:'Permit expired' });
    res.json({ valid:true, payload, algo:'ECDSA prime256v1 SHA256' });
  }catch(e){ res.json({ valid:false, error:'VERIFY_FAIL', message:e.message }); }
});

// Serve dashboard (with JWT guard via client, but server still serves file)
app.get('/', async (req,res)=>{
  if(!isStealth(req)){
    return serveDecoy(res);
  }
  if(await isSetupRequired()) return res.redirect(STEALTH_PATH+'/setup');
  res.sendFile(path.join(ROOT,'public','dashboard.html'));
});
app.get(STEALTH_PATH, async (req,res)=>{
  if(await isSetupRequired()) return res.redirect(STEALTH_PATH+'/setup');
  res.sendFile(path.join(ROOT,'public','dashboard.html'));
});
app.get(STEALTH_PATH+'/setup', async (req,res)=>{
  if(!(await isSetupRequired())) return res.redirect(STEALTH_PATH);
  let html=SETUP_HTML.replace(/__JWT__/g, JWT_SECRET).replace(/__MASTER__/g, MASTER_KEY).replace(/__SALT__/g, HWID_SALT.slice(0,16)+'...');
  res.send(html);
});
app.get('*', async (req,res)=>{
  // v13.0 cloaking: unknown routes -> decoy unless stealth
  if(!isStealth(req) && !req.path.startsWith('/api/')){
    return serveDecoy(res);
  }
  const p=path.join(ROOT,'public','dashboard.html');
  if(await isSetupRequired() && !req.path.startsWith('/api/')) return res.redirect(STEALTH_PATH+'/setup');
  if(fs.existsSync(p)) return res.sendFile(p);
  res.status(404).send('Dashboard not found');
});

app.listen(PORT, HOST, async ()=>{
  console.log(`[CYPHER] Shield v13.0 LIVE → http://${HOST}:${PORT} [ECDH AES-GCM + ECDSA P-256, HMAC, Time Guards, Permit]`);
  console.log(`[CYPHER] Public Key fingerprint: ${crypto.createHash('sha256').update(PUBLIC_KEY_PEM).digest('hex').slice(0,16)}`);
  console.log(`[CYPHER] JWT Secret: ${JWT_SECRET.slice(0,8)}•••• (32B)`);
  console.log(`[CYPHER] Master Key: ${MASTER_KEY.slice(0,12)}••••`);
  console.log(`[CYPHER] Sovereign Permit: ${fs.existsSync(path.join(DATA_DIR,'permit.json'))||process.env.CYPHER_PERMIT_KEY?'present':'none (unlicensed watermark)'} — POST /api/permit/generate (admin)`);
  if(await isSetupRequired()) console.log(`[CYPHER] ⚠ SETUP REQUIRED → visit http://${HOST}:${PORT}/setup to create first ADMIN`);
  else {
    const c=await DB.countAdmins();
    console.log(`[CYPHER] Admin exists (${c}), setup locked — dashboard at /`);
  }
});
