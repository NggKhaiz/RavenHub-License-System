import { performance } from 'node:perf_hooks';
const N = 5000;
const isBun = typeof Bun !== 'undefined';
let db, run, get;
if (isBun) {
  const { Database } = await import('bun:sqlite');
  db = new Database(':memory:');
  db.exec('CREATE TABLE k (key TEXT PRIMARY KEY, data TEXT, exp INTEGER)');
  run = db.prepare('INSERT OR REPLACE INTO k VALUES (?,?,?)');
  get = db.prepare('SELECT data FROM k WHERE key = ?');
} else {
  const Database = (await import('better-sqlite3')).default;
  db = new Database(':memory:');
  db.exec('CREATE TABLE k (key TEXT PRIMARY KEY, data TEXT, exp INTEGER)');
  run = db.prepare('INSERT OR REPLACE INTO k VALUES (?,?,?)');
  get = db.prepare('SELECT data FROM k WHERE key = ?');
}
const rows = Array.from({length:N},(_,i)=>[`KEY-${i}`.padEnd(24), JSON.stringify({hwid:'h'.repeat(64),exp:Date.now()+i}), Date.now()+i]);
let t0 = performance.now();
for (const r of rows) run.run(...r);
const ins = performance.now() - t0;
t0 = performance.now();
let ok = 0;
for (let i=0;i<N;i++){ const r = get.get(`KEY-${i}`.padEnd(24)); if (r) ok++; }
const sel = performance.now() - t0;
console.log(`${isBun?'bun:sqlite':'node+better-sqlite3'}: insert ${N} = ${ins.toFixed(1)}ms (${Math.round(N/ins*1000)}/s) | select ${ok}/${N} = ${sel.toFixed(1)}ms (${Math.round(N/sel*1000)}/s)`);
db.close?.();
