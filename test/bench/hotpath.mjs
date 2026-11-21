/**
 * FoxForge/RavenHub — license hot-path benchmark.
 * Measures the FULL server-side validation cost per handshake:
 *   ECDH ephemeral + shared + HKDF | AES-256-GCM open/seal | ECDSA sign + verify | HMAC precheck
 *
 * Run:
 *   node test/bench/hotpath.mjs
 *   bun  test/bench/hotpath.mjs
 *   python3 -m ziglang run test/bench/hotpath.zig   (zig subset)
 */
import { performance } from 'node:perf_hooks';
import { randomBytes, createHmac, timingSafeEqual, generateKeyPairSync, sign, verify, createECDH, createHash, hkdfSync, createCipheriv, createDecipheriv } from 'node:crypto';

const N = Number(process.argv[2] || 2000);

// ── shared fixtures ─────────────────────────────────────────────
const identity = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privPem = identity.privateKey.export({ type: 'pkcs8', format: 'pem' });
const pubPem = identity.publicKey.export({ type: 'spki', format: 'pem' });
const key32 = randomBytes(32);
const salt = randomBytes(32);
const hwid = createHmac('sha256', salt).update('component-data').digest('hex');
const keyBody = randomBytes(8).toString('hex').toUpperCase();
const keyPrefix = 'FOX';
const keyChk = createHmac('sha256', salt).update(`FF1|keycheck|${keyPrefix}|${keyBody}`).digest('hex').slice(0, 8).toUpperCase();
const licenseKey = `${keyPrefix}-${keyBody}-${keyChk}`;

function bench(name, fn) {
  fn(1); // warmup + JIT
  const t0 = performance.now();
  for (let i = 0; i < N; i++) fn(i);
  const t1 = performance.now();
  const usPerOp = ((t1 - t0) * 1000) / N;
  console.log(`  ${name.padEnd(46)} ${usPerOp.toFixed(1).padStart(9)} µs/op   ${Math.round(1e6 / usPerOp).toLocaleString('en-US').padStart(9)} ops/s`);
  return usPerOp;
}

console.log(`\n▶ runtime: ${typeof Bun !== 'undefined' ? 'Bun ' + Bun.version : 'Node ' + process.version}  |  N=${N}\n`);

// 1. ECDSA sign + verify (server signs response, client verifies)
bench('ECDSA P-256 sign + verify', () => {
  const payload = Buffer.from('FF1|license-res|{"nonce":"abc","exp":123}');
  const sig = sign('sha256', payload, privPem);
  if (!verify('sha256', payload, pubPem, sig)) throw new Error('sig');
});

// 2. ECDH: server per-request ephemeral + derive
bench('ECDH gen ephemeral + computeShared', () => {
  const e = createECDH('prime256v1');
  e.generateKeys();
  const peer = createECDH('prime256v1');
  peer.generateKeys();
  const shared = e.computeSecret(peer.getPublicKey());
  if (shared.length !== 32) throw new Error('shared');
});

// 3. HKDF derive (directional keys)
const ikm = randomBytes(32);
bench('HKDF-SHA256 → 32B', () => {
  Buffer.from(hkdfSync('sha256', ikm, 'nonce', 'FF1|dir|c2s', 32));
});

// 4. AES-256-GCM seal + open (512B payload)
const plain = randomBytes(512);
bench('AES-256-GCM seal+open 512B (with AAD)', () => {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key32, iv);
  c.setAAD(Buffer.from('FF1|nonce|c2s'));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  const tag = c.getAuthTag();
  const d = createDecipheriv('aes-256-gcm', key32, iv);
  d.setAAD(Buffer.from('FF1|nonce|c2s'));
  d.setAuthTag(tag);
  Buffer.concat([d.update(ct), d.final()]);
});

// 5. HMAC key precheck (anti brute-force filter)
bench('HMAC key precheck + timingSafeEqual', () => {
  const chk = createHmac('sha256', salt).update(`FF1|keycheck|${keyPrefix}|${keyBody}`).digest('hex').slice(0, 8).toUpperCase();
  if (!timingSafeEqual(Buffer.from(chk), Buffer.from(keyChk))) throw new Error('chk');
});

// 6. FULL server handshake (what /api/validate costs)
bench('FULL handshake (ECDH+HKDF+AEAD open+HMAC+ECDSA v+s)', () => {
  const nonce = randomBytes(16).toString('hex');
  // client view: ephemeral
  const clientE = createECDH('prime256v1'); clientE.generateKeys();
  const serverE = createECDH('prime256v1'); serverE.generateKeys();
  const shared = serverE.computeSecret(clientE.getPublicKey());
  const kC2S = Buffer.from(hkdfSync('sha256', shared, nonce, 'FF1|dir|c2s', 32));
  // request AEAD
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', kC2S, iv);
  c.setAAD(Buffer.from(`FF1|${nonce}|c2s`));
  const ct = Buffer.concat([c.update(Buffer.from(JSON.stringify({ key: licenseKey, hwid }))), c.final()]);
  const tag = c.getAuthTag();
  // server: open
  const d = createDecipheriv('aes-256-gcm', kC2S, iv);
  d.setAAD(Buffer.from(`FF1|${nonce}|c2s`)); d.setAuthTag(tag);
  const req = JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString());
  // server: hmac precheck
  const chk = createHmac('sha256', salt).update(`FF1|keycheck|${req.key.split('-')[0]}|${req.key.split('-')[1]}`).digest('hex').slice(0, 8).toUpperCase();
  if (chk !== req.key.split('-')[2]) throw new Error('hmac');
  // server: sign response
  const respPayload = { nonce: req.key, hwid: req.hwid, exp: Date.now() + 3600000 };
  const sig = sign('sha256', Buffer.from('FF1|license-res|' + JSON.stringify(respPayload)), privPem);
  if (!verify('sha256', Buffer.from('FF1|license-res|' + JSON.stringify(respPayload)), pubPem, sig)) throw new Error('sig');
});

console.log('');
