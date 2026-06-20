// crypto-keys.cjs — Ed25519 keypair management cho free hosting (env-var based).
// Không lưu file. Private key và public key đều lưu trong env vars.
//
// Setup lần đầu:  node crypto-keys.cjs
//   → in ra 2 env vars cần set trên hosting platform
'use strict';
const crypto = require('crypto');

function _parsePem(pem) {
  // env vars trên Render/Railway lưu \n thật, hoặc literal '\n' - handle cả hai.
  return (pem || '').replace(/\\n/g, '\n');
}

function ensureKeys() {
  if (!process.env.PRIVATE_KEY_PEM || !process.env.PUBLIC_KEY_PEM) {
    console.error('\n❌ Thiếu PRIVATE_KEY_PEM và/hoặc PUBLIC_KEY_PEM trong env.\n');
    console.error('   Chạy: node crypto-keys.cjs   để sinh keypair mới.\n');
    process.exit(1);
  }
}

function getPrivateKey() {
  ensureKeys();
  return crypto.createPrivateKey(_parsePem(process.env.PRIVATE_KEY_PEM));
}

function getPublicKeyPem() {
  ensureKeys();
  return _parsePem(process.env.PUBLIC_KEY_PEM);
}

function signPayload(payloadObj) {
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.sign(null, Buffer.from(payloadB64), getPrivateKey());
  return `${payloadB64}.${sig.toString('base64url')}`;
}

// Chạy trực tiếp → sinh keypair, in env vars để copy vào hosting
if (require.main === module) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\n/g, '\\n');
  const pubPem  = publicKey.export({ type: 'spki', format: 'pem' }).replace(/\n/g, '\\n');
  console.log('\n✅ Keypair mới — copy 2 dòng dưới vào Environment Variables trên hosting:\n');
  console.log(`PRIVATE_KEY_PEM=${privPem}`);
  console.log(`PUBLIC_KEY_PEM=${pubPem}`);
  console.log('\n⚠️  Lưu PRIVATE_KEY_PEM ở chỗ an toàn riêng. Mất key = mọi token cũ không dùng được nữa.\n');
}

module.exports = { ensureKeys, getPrivateKey, getPublicKeyPem, signPayload };
