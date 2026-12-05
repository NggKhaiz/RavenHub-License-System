/**
 * P1 — RavenHub core crypto unit tests.
 * Run: node --test test/unit/
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, generateKeyPairSync } from 'node:crypto';

import {
  canonical,
  seal,
  open,
  openText,
  hkdf,
  generateEphemeral,
  PURPOSES,
  generateSigningKeys,
  sign,
  verify,
  verifyOrThrow,
  keyFingerprint,
  pack,
  unpack,
  verifyEnvelope,
  generateKey,
  precheckKey,
  normalizeKey,
  checksum,
  deriveHwid,
  deriveHwidFromRaw,
  shortHwid,
  timingEqual,
  randHex,
  RavenError,
  PROTOCOL_VERSION,
} from '../../packages/core/src/index.js';
import { hkdfManual } from '../../packages/core/src/kdf.js';

describe('canonical JSON', () => {
  test('key order is irrelevant', () => {
    assert.equal(canonical({ a: 1, b: 2 }), canonical({ b: 2, a: 1 }));
    assert.equal(canonical({ x: { q: 1, p: 2 } }), canonical({ x: { p: 2, q: 1 } }));
  });
  test('explicit shape', () => {
    assert.equal(canonical({ b: 1, a: [3, { d: 4, c: 5 }] }), '{"a":[3,{"c":5,"d":4}],"b":1}');
  });
  test('undefined values dropped, undefined in arrays → null', () => {
    assert.equal(canonical({ a: 1, z: undefined }), '{"a":1}');
    assert.equal(canonical([1, undefined]), '[1,null]');
  });
  test('rejects unsafe types', () => {
    assert.throws(() => canonical({ a: NaN }), RavenError);
    assert.throws(() => canonical({ a: Infinity }), RavenError);
    assert.throws(() => canonical({ a: () => {} }), RavenError);
    assert.throws(() => canonical({ a: 1n }), RavenError);
  });
});

describe('AEAD (AES-256-GCM)', () => {
  const key = randomBytes(32);
  test('roundtrip with AAD', () => {
    const box = seal(key, 'hello raven', 'nonce|app|c2s');
    assert.equal(openText(key, box, 'nonce|app|c2s'), 'hello raven');
  });
  test('wrong AAD fails closed', () => {
    const box = seal(key, 'secret', 'ctx-a');
    assert.throws(() => open(key, box, 'ctx-b'), (e) => e.code === 'AEAD_AUTH_FAILED');
  });
  test('wrong key fails', () => {
    const box = seal(key, 'secret', 'ctx');
    assert.throws(() => open(randomBytes(32), box, 'ctx'), (e) => e.code === 'AEAD_AUTH_FAILED');
  });
  test('tampered ciphertext fails', () => {
    const box = seal(key, 'secret', 'ctx');
    const raw = Buffer.from(box.ct, 'base64');
    raw[0] ^= 0xff;
    assert.throws(() => open(key, { ...box, ct: raw.toString('base64') }, 'ctx'), (e) => e.code === 'AEAD_AUTH_FAILED');
  });
  test('empty AAD rejected (AAD mandatory)', () => {
    assert.throws(() => seal(key, 'x', ''), (e) => e.code === 'INVALID_ARGUMENT');
    assert.throws(() => seal(key, 'x', null), (e) => e.code === 'INVALID_ARGUMENT');
  });
  test('non-32-byte key rejected', () => {
    assert.throws(() => seal(randomBytes(16), 'x', 'ctx'), (e) => e.code === 'INVALID_ARGUMENT');
  });
});

describe('HKDF', () => {
  const ikm = randomBytes(32);
  test('builtin matches manual extract+expand (RFC5869 algorithm)', () => {
    const salt = 'salty';
    const info = 'FF1|test|context';
    assert.deepEqual(hkdf(ikm, salt, info, 42), hkdfManual(ikm, salt, info, 42));
  });
  test('empty salt matches manual (HMAC zero-pad equivalence)', () => {
    assert.deepEqual(hkdf(ikm, '', 'info-x', 32), hkdfManual(ikm, '', 'info-x', 32));
  });
  test('info separation → different keys', () => {
    assert.notDeepEqual(hkdf(ikm, 's', 'ctx-1'), hkdf(ikm, 's', 'ctx-2'));
  });
  test('ikm separation → different keys', () => {
    assert.notDeepEqual(hkdf(ikm, 's', 'ctx'), hkdf(randomBytes(32), 's', 'ctx'));
  });
  test('invalid args rejected', () => {
    assert.throws(() => hkdf(Buffer.alloc(0), 's', 'i'));
    assert.throws(() => hkdf(ikm, 's', 'i', 0));
  });
});

describe('ECDH P-256', () => {
  test('both sides derive identical session key', () => {
    const a = generateEphemeral();
    const b = generateEphemeral();
    const salt = randHex(8);
    const ka = a.derive(b.publicKeyB64, salt, 'FF1|ecdhe|ctx');
    const kb = b.derive(a.publicKeyB64, salt, 'FF1|ecdhe|ctx');
    assert.deepEqual(ka, kb);
    assert.equal(ka.length, 32);
  });
  test('different info → different keys', () => {
    const a = generateEphemeral();
    const b = generateEphemeral();
    const k1 = a.derive(b.publicKeyB64, 's', 'ctx-1');
    const k2 = a.derive(b.publicKeyB64, 's', 'ctx-2');
    assert.notDeepEqual(k1, k2);
  });
  test('garbage peer key fails closed', () => {
    const a = generateEphemeral();
    assert.throws(() => a.computeShared(Buffer.from('garbage').toString('base64')), (e) => e.code === 'ECDH_FAILED');
    assert.throws(() => a.computeShared('not base64!!'), (e) => e.code === 'ECDH_FAILED');
  });
  test('non-P256 SPKI (e.g. RSA) rejected', () => {
    const a = generateEphemeral();
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rsaB64 = rsa.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    assert.throws(() => a.computeShared(rsaB64), (e) => e.code === 'ECDH_FAILED');
  });
});

describe('ECDSA P-256 + domain separation', () => {
  const { privateKeyPem, publicKeyPem } = generateSigningKeys();
  const payload = { key: 'RAVEN-1', hwid: 'a'.repeat(64), exp: 1799999999999 };

  test('sign → verify', () => {
    const sig = sign(privateKeyPem, PURPOSES.LICENSE_RES, payload);
    assert.equal(verify(publicKeyPem, PURPOSES.LICENSE_RES, payload, sig), true);
  });
  test('signature independent of payload key order', () => {
    // ECDSA uses a random nonce → sig bytes differ per call; correctness = both verify
    const sig1 = sign(privateKeyPem, PURPOSES.LICENSE_RES, { a: 1, b: 2 });
    const sig2 = sign(privateKeyPem, PURPOSES.LICENSE_RES, { b: 2, a: 1 });
    assert.equal(verify(publicKeyPem, PURPOSES.LICENSE_RES, { b: 2, a: 1 }, sig1), true);
    assert.equal(verify(publicKeyPem, PURPOSES.LICENSE_RES, { a: 1, b: 2 }, sig2), true);
    // and a sig over the same canonical message cross-verifies
    assert.equal(verify(publicKeyPem, PURPOSES.LICENSE_RES, { b: 2, a: 1 }, sig1), true);
  });
  test('tampered payload fails', () => {
    const sig = sign(privateKeyPem, PURPOSES.LICENSE_RES, payload);
    assert.equal(verify(publicKeyPem, PURPOSES.LICENSE_RES, { ...payload, exp: 1 }, sig), false);
  });
  test('cross-purpose replay fails (domain separation)', () => {
    const sig = sign(privateKeyPem, PURPOSES.LICENSE_RES, payload);
    assert.equal(verify(publicKeyPem, PURPOSES.NODE_FRAME, payload, sig), false);
  });
  test('wrong key fails', () => {
    const other = generateSigningKeys();
    const sig = sign(privateKeyPem, PURPOSES.LICENSE_RES, payload);
    assert.equal(verify(other.publicKeyPem, PURPOSES.LICENSE_RES, payload, sig), false);
  });
  test('garbage signature returns false (never throws)', () => {
    assert.equal(verify(publicKeyPem, PURPOSES.LICENSE_RES, payload, 'AAAA'), false);
    assert.equal(verify(publicKeyPem, PURPOSES.LICENSE_RES, payload, ''), false);
    assert.equal(verify('not-a-key', PURPOSES.LICENSE_RES, payload, 'x'), false);
  });
  test('verifyOrThrow throws RavenError', () => {
    assert.throws(() => verifyOrThrow(publicKeyPem, PURPOSES.LICENSE_RES, payload, 'bad'), RavenError);
  });
  test('keyFingerprint stable + 16 hex', () => {
    const fp = keyFingerprint(publicKeyPem);
    assert.match(fp, /^[0-9a-f]{16}$/);
    assert.equal(fp, keyFingerprint(publicKeyPem));
    const other = generateSigningKeys();
    assert.notEqual(fp, keyFingerprint(other.publicKeyPem));
  });
});

describe('signed envelope', () => {
  const { privateKeyPem, publicKeyPem } = generateSigningKeys();
  const kid = keyFingerprint(publicKeyPem);

  test('pack → unpack roundtrip', () => {
    const env = pack(privateKeyPem, PURPOSES.LICENSE_RES, { nonce: 'n1', exp: 123 }, kid);
    const payload = unpack(publicKeyPem, env, { purpose: PURPOSES.LICENSE_RES, kid });
    assert.deepEqual(payload, { nonce: 'n1', exp: 123 });
  });
  test('purpose mismatch fails', () => {
    const env = pack(privateKeyPem, PURPOSES.LICENSE_RES, { x: 1 }, kid);
    assert.throws(() => unpack(publicKeyPem, env, { purpose: PURPOSES.NODE_FRAME }), (e) => e.code === 'PURPOSE_MISMATCH');
  });
  test('kid mismatch fails', () => {
    const env = pack(privateKeyPem, PURPOSES.LICENSE_RES, { x: 1 }, kid);
    assert.throws(() => unpack(publicKeyPem, env, { purpose: PURPOSES.LICENSE_RES, kid: 'ffff' }), (e) => e.code === 'KID_MISMATCH');
  });
  test('tampered payload fails', () => {
    const env = pack(privateKeyPem, PURPOSES.LICENSE_RES, { exp: 100 }, kid);
    const tampered = { ...env, d: JSON.stringify({ exp: 999 }) };
    assert.throws(() => unpack(publicKeyPem, tampered, { purpose: PURPOSES.LICENSE_RES }), (e) => e.code === 'INVALID_SIGNATURE');
  });
  test('wrong version fails', () => {
    const env = pack(privateKeyPem, PURPOSES.LICENSE_RES, { x: 1 }, kid);
    assert.throws(() => unpack(publicKeyPem, { ...env, v: 2 }, {}), (e) => e.code === 'ENVELOPE_VERSION');
  });
  test('verifyEnvelope boolean variant', () => {
    const env = pack(privateKeyPem, PURPOSES.LICENSE_RES, { x: 1 }, kid);
    assert.equal(verifyEnvelope(publicKeyPem, env, { purpose: PURPOSES.LICENSE_RES }), true);
    assert.equal(verifyEnvelope(publicKeyPem, { ...env, s: 'zzz' }, { purpose: PURPOSES.LICENSE_RES }), false);
  });
});

describe('key format v1', () => {
  const salt = randomBytes(32);

  test('generate → precheck ok', () => {
    const { key, prefix, body } = generateKey({ prefix: 'MyApp', salt });
    assert.match(key, /^[A-Z][A-Z0-9_-]{0,31}-[0-9A-F]{16}-[0-9A-F]{8}$/);
    const r = precheckKey(key, salt);
    assert.equal(r.ok, true);
    assert.equal(r.prefix, 'MYAPP');
    assert.equal(r.body, body);
  });
  test('lowercase/whitespace input normalized', () => {
    const { key } = generateKey({ prefix: 'RAVEN', salt });
    const r = precheckKey(`  ${key.toLowerCase()}  `, salt);
    assert.equal(r.ok, true);
  });
  test('tampered body fails checksum', () => {
    const { key } = generateKey({ prefix: 'RAVEN', salt });
    const parts = key.split('-');
    // flip last hex char safely (no int-precision issues)
    const last = parts[1].at(-1);
    parts[1] = parts[1].slice(0, -1) + (last === 'A' ? 'B' : 'A');
    const r = precheckKey(parts.join('-'), salt);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'HMAC_CHECK_FAILED');
  });
  test('wrong salt fails', () => {
    const { key } = generateKey({ prefix: 'RAVEN', salt });
    assert.equal(precheckKey(key, randomBytes(32)).ok, false);
  });
  test('garbage format fails', () => {
    for (const k of ['', 'abc', 'RAVEN-123', 'raven-XXXXXXXXXXXXXXXX-XXXXXXXX', 'RAVEN-XXXXXXXXXXXXXXXX-XXXXXXXX-ZZZZZZZZ']) {
      assert.equal(precheckKey(k, salt).ok, false);
    }
  });
  test('checksum deterministic + domain-separated by prefix', () => {
    assert.equal(checksum('A', '0'.repeat(16), salt), checksum('A', '0'.repeat(16), salt));
    assert.notEqual(checksum('A', '0'.repeat(16), salt), checksum('B', '0'.repeat(16), salt));
  });
  test('normalizeKey throws on bad input', () => {
    assert.throws(() => normalizeKey('nope'), RavenError);
    const { key } = generateKey({ prefix: 'RAVEN', salt });
    assert.equal(normalizeKey(key.toLowerCase()), key);
  });
  test('invalid prefix rejected at generation', () => {
    assert.throws(() => generateKey({ prefix: '1BAD', salt }), (e) => e.code === 'INVALID_FORMAT');
    assert.throws(() => generateKey({ prefix: 'with space', salt }), (e) => e.code === 'INVALID_FORMAT');
  });
});

describe('HWID', () => {
  const salt = randomBytes(32);
  const comps = { cpu: 'c1', disk: 'd1', mac: 'aa:bb', arch: 'x64' };

  test('deterministic', () => {
    assert.equal(deriveHwid(comps, salt), deriveHwid({ ...comps }, salt));
  });
  test('component order irrelevant', () => {
    assert.equal(deriveHwid(comps, salt), deriveHwid({ arch: 'x64', mac: 'aa:bb', disk: 'd1', cpu: 'c1' }, salt));
  });
  test('per-app salt → unlinkable across apps', () => {
    assert.notEqual(deriveHwid(comps, salt), deriveHwid(comps, randomBytes(32)));
  });
  test('component change → different hwid', () => {
    assert.notEqual(deriveHwid(comps, salt), deriveHwid({ ...comps, disk: 'd2' }, salt));
  });
  test('64-hex output', () => {
    assert.match(deriveHwid(comps, salt), /^[0-9a-f]{64}$/);
  });
  test('invalid inputs fail', () => {
    assert.throws(() => deriveHwid({}, salt));
    assert.throws(() => deriveHwid({ a: null }, salt));
    assert.throws(() => deriveHwid({ a: 'x'.repeat(600) }, salt));
    assert.throws(() => deriveHwidFromRaw('x', salt));
  });
  test('raw variant + short display', () => {
    const hw = deriveHwidFromRaw('device-raw-42', salt);
    assert.match(hw, /^[0-9a-f]{64}$/);
    assert.equal(shortHwid(hw), `${hw.slice(0, 8)}…${hw.slice(-4)}`);
    assert.equal(shortHwid('bad'), '????????');
  });
});

describe('full license handshake simulation (server ⇄ client)', () => {
  test('ECDH → directional keys → AEAD request → ECDSA/ECDH-auth response', () => {
    const { privateKeyPem, publicKeyPem } = generateSigningKeys();
    const kid = keyFingerprint(publicKeyPem);

    // -- client init
    const client = generateEphemeral();
    const nonce = randHex(16);

    // -- server responds with its ephemeral + transcript auth
    // auth MUST be signed by the server's LONG-TERM identity key so the client
    // can verify with the embedded public key (anti key-substitution/MITM)
    const server = generateEphemeral();
    const transcript = { cp: client.publicKeyB64, sp: server.publicKeyB64, nonce, v: PROTOCOL_VERSION };
    const authSig = sign(privateKeyPem, PURPOSES.HANDSHAKE_AUTH, transcript);

    // -- both sides derive BOTH directional keys (same info labels per direction)
    const salt = nonce;
    const kC2S = client.derive(server.publicKeyB64, salt, 'FF1|dir|c2s'); // client sends with this
    const kC2Sr = server.derive(client.publicKeyB64, salt, 'FF1|dir|c2s'); // server receives with this
    const kS2C = server.derive(client.publicKeyB64, salt, 'FF1|dir|s2c'); // server sends with this
    const kS2Cr = client.derive(server.publicKeyB64, salt, 'FF1|dir|s2c'); // client receives with this
    assert.deepEqual(kC2S, kC2Sr, 'c2s direction keys must match');
    assert.deepEqual(kS2C, kS2Cr, 's2c direction keys must match');
    assert.notDeepEqual(kC2S, kS2C, 'directions must be separated (reflection defense)');
    const kC2S2 = hkdf(client.computeShared(server.publicKeyB64), salt, 'FF1|dir|c2s');
    assert.deepEqual(kC2S, kC2S2);

    // client verifies server transcript (anti key-substitution)
    assert.equal(verify(publicKeyPem, PURPOSES.HANDSHAKE_AUTH, transcript, authSig), true);
    assert.equal(
      verify(publicKeyPem, PURPOSES.HANDSHAKE_AUTH, { ...transcript, nonce: 'evil' }, authSig),
      false
    );

    // -- client encrypts request (AAD binds nonce + direction)
    const aadC2S = `FF1|${nonce}|c2s`;
    const reqBox = seal(kC2S, JSON.stringify({ key: 'RAVEN-ABC', hwid: 'h'.repeat(64) }), aadC2S);
    const req = JSON.parse(openText(kC2S, reqBox, aadC2S)); // server side open
    assert.equal(req.key, 'RAVEN-ABC');

    // wrong-direction AAD must fail (reflection attack)
    assert.throws(() => open(kS2C, reqBox, `FF1|${nonce}|c2s`), (e) => e.code === 'AEAD_AUTH_FAILED');

    // -- server responds: signed payload, encrypted under S2C key
    const respPayload = { nonce, hwid: 'h'.repeat(64), exp: Date.now() + 3600_000, key: req.key };
    const env = pack(privateKeyPem, PURPOSES.LICENSE_RES, respPayload, kid);
    const aadS2C = `FF1|${nonce}|s2c`;
    const respBox = seal(kS2C, JSON.stringify(env), aadS2C);

    // -- client verifies (client receives under its copy of the s2c key)
    const respEnv = JSON.parse(openText(kS2Cr, respBox, aadS2C));
    const got = unpack(publicKeyPem, respEnv, { purpose: PURPOSES.LICENSE_RES, kid });
    assert.equal(got.nonce, nonce);
    assert.equal(got.exp > Date.now(), true);
  });
});

describe('helpers', () => {
  test('timingEqual', () => {
    assert.equal(timingEqual('abc', 'abc'), true);
    assert.equal(timingEqual('abc', 'abd'), false);
    assert.equal(timingEqual('abc', 'abcd'), false);
  });
  test('randHex length', () => {
    assert.equal(randHex(8).length, 16);
    assert.match(randHex(8), /^[0-9a-f]+$/);
  });
});
