/**
 * P4 tests — Lua/LuaU engine (parser/printer/transforms/VM) + sdk-lua.
 * Semantic equivalence oracle = fengari (real Lua 5.3 interpreter in JS).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from '../../packages/engines/lua/src/parser.js';
import { printChunk } from '../../packages/engines/lua/src/printer.js';
import { runLua } from '../../packages/engines/lua/src/runner.js';
import { renameLocals } from '../../packages/engines/lua/src/transforms/rename.js';
import { encryptStrings, decoderSource } from '../../packages/engines/lua/src/transforms/strings.js';
import { opaqueConstants, OPAQUE_LOCAL } from '../../packages/engines/lua/src/transforms/const.js';
import { envelope } from '../../packages/engines/lua/src/transforms/envelope.js';
import { protect } from '../../packages/engines/lua/src/protect.js';
import { emitChunk } from '../../packages/engines/lua/src/vm/emit.js';

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const CORPUS = path.join(ROOT, 'test/corpus/lua');
const files = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.lua'));
const read = (f) => fs.readFileSync(path.join(CORPUS, f), 'utf8');

const SEED = 0xc0ffee;

describe('parser/printer roundtrip', () => {
  for (const f of files) {
    test(`roundtrip ${f}`, () => {
      const src = read(f);
      const a = runLua(src);
      assert.ok(a.ok, a.error);
      const printed = printChunk(parse(src));
      const b = runLua(printed);
      assert.ok(b.ok, b.error);
      assert.equal(b.output, a.output);
    });
  }
  test('fail-closed on unsupported syntax', () => {
    assert.throws(() => parse('local x = @oops'), /unexpected/);
    assert.throws(() => parse('goto done'), /unexpected/);
  });
});

describe('transforms: strings + const + rename + envelope', () => {
  function transform(src, seed = SEED) {
    const ast = parse(src);
    const st = encryptStrings(ast, seed, '_S');
    const ct = opaqueConstants(ast, seed);
    if (st.count > 0) {
      const dec = parse(decoderSource(seed, '_S'));
      ast.body = [...dec.body, ...ast.body];
    }
    if (ct.count > 0) {
      ast.body = [{ type: 'Local', names: [OPAQUE_LOCAL], exprs: [{ type: 'Number', value: ct.oz }] }, ...ast.body];
    }
    let env = null;
    if (st.count > 0) env = envelope(ast, { seed, stringCount: st.count, buildId: 'P4T', decoderName: '_S' });
    if (env) ast.body = [...ast.body.slice(0, 0), ...env.preamble, env.wrap];
    // envelope() wraps current body (which includes prepended decoder) — mirror protect assembly instead:
    renameLocals(ast, seed);
    return printChunk(ast);
  }
  // NOTE: envelope must wrap only the program body — use protect() for the
  // canonical pipeline; here we test components on a body WITHOUT decoder
  // prepended inside envelope (re-assembled manually):
  function transformSafe(src, seed = SEED) {
    const ast = parse(src);
    const st = encryptStrings(ast, seed, '_S');
    const ct = opaqueConstants(ast, seed);
    let env = null;
    if (st.count > 0) env = envelope(ast, { seed, stringCount: st.count, buildId: 'P4T', decoderName: '_S' });
    let head = [];
    if (st.count > 0) head = parse(decoderSource(seed, '_S')).body;
    if (ct.count > 0) head.push({ type: 'Local', names: [OPAQUE_LOCAL], exprs: [{ type: 'Number', value: ct.oz }] });
    if (env) head = [...head, ...env.preamble, env.wrap];
    else head = [...head, ...ast.body];
    ast.body = head;
    renameLocals(ast, seed);
    return printChunk(ast);
  }

  for (const f of files) {
    test(`equivalence ${f}`, () => {
      const src = read(f);
      const a = runLua(src);
      const b = runLua(transformSafe(src));
      assert.ok(a.ok && b.ok, b.error);
      assert.equal(b.output, a.output);
    });
  }

  test('no plaintext string literals leak (3+ chars)', () => {
    const src = read('strings.lua');
    const out = transformSafe(src);
    const lits = [...src.matchAll(/"([^"]{3,})"/g)].map((m) => m[1]);
    for (const lit of lits) {
      assert.ok(!out.includes(`"${lit}"`), `leaked plaintext: ${lit}`);
    }
  });

  test('integrity tamper → limbo (no original output)', () => {
    const src = "print('hello fox')\n";
    const good = protect(src, { seed: 0xC0FFEE, buildId: 't2', profile: 'max' }).code;
    // max output = xor+base64 payload behind the license gate; the wrapper's
    // integrity hash makes ANY payload-byte tamper fall into limbo (was:
    // envelope watermark slot+1 — now the envelope itself lives in the blob)
    const m = good.match(/"([A-Za-z0-9+/=]{80,})"/);
    assert.ok(m, 'payload blob must exist');
    const flipped = (m[1][0] === 'A' ? 'B' : 'A') + m[1].slice(1);
    const tampered = good.replace(m[1], flipped);
    assert.notEqual(tampered, good, 'tamper must change code');
    const lic = '_G._FF_LIC = 1\n';
    const ok = runLua(lic + good);
    const bad = runLua(lic + tampered);
    assert.ok(ok.ok, ok.error);
    assert.ok(bad.ok, bad.error);
    assert.equal(ok.output, 'hello fox\n', 'untampered+licensed prints');
    assert.equal(bad.output, '', 'tampered must NOT print original (limbo decoy)');
  });
});

describe('VM (profile=max)', () => {
  for (const f of files) {
    test(`vm equivalence ${f}`, () => {
      const src = read(f);
      const a = runLua(src);
      const { code, stats } = protect(src, { seed: SEED, profile: 'max', buildId: 'VM1' });
      const b = runLua('_FF_LIC = 1\n' + code);
      assert.ok(a.ok && b.ok, b.error);
      assert.equal(b.output, a.output);
      assert.ok(stats.strings >= 0);
    });
  }

  test('license gate: without _FF_LIC → no real output (limbo)', () => {
    const src = 'local function c(n) if n < 0 then return "neg" else return "pos" end end print(c(-5), c(5))';
    const { code } = protect(src, { seed: SEED, profile: 'max' });
    const gated = runLua(code); // no _FF_LIC
    assert.ok(gated.ok, gated.error);
    assert.ok(!gated.output.includes('neg') && !gated.output.includes('pos'),
      `must not leak output, got: ${gated.output}`);
  });

  test('tampered payload → rejected (bad decode / no correct answer)', () => {
    const src = 'local function c(n) return n + 1 end print(c(41))';
    const { code } = protect(src, { seed: SEED, profile: 'max' });
    // corrupt the payload DECODE SLOT (was: a digit inside the bc blob —
    // the bc blob now lives inside the payload). Wrong keystream → garbage
    // source → integrity hash mismatch → deterministic limbo.
    const m = code.match(/,\s*(5\d{5})\s*\)/);
    assert.ok(m, 'payload slot not found');
    const corrupted = code.replace(`, ${m[1]})`, `, ${parseInt(m[1], 10) + 1})`);
    assert.notEqual(corrupted, code, 'corruption must change code');
    const r = runLua('_FF_LIC = 1\n' + corrupted);
    // limbo (no output) or a runtime error — never the right answer
    if (r.ok) assert.notEqual(r.output.trim(), '42', 'must not compute correct result');
    else assert.ok(r.error.length > 0);
  });

  test('per-build uniqueness: different seeds → different code shape', () => {
    const src = read('tables.lua');
    const a = protect(src, { seed: 1, profile: 'max' }).code;
    const b = protect(src, { seed: 2, profile: 'max' }).code;
    assert.notEqual(a, b);
    // both still semantically correct
    const orig = runLua(read('tables.lua'));
    assert.equal(runLua('_FF_LIC = 1\n' + a).output, orig.output);
    assert.equal(runLua('_FF_LIC = 1\n' + b).output, orig.output);
  });

  test('anti-deobf: raw max output exposes zero structure', () => {
    const { code } = protect(read('tables.lua'), { seed: SEED, profile: 'max' });
    // the WHOLE program (dispatch, K tables, literals) lives inside an
    // xor+base64 payload that only the license gate ever decodes
    assert.match(code, /_FF_LIC == 1/, 'outer license gate missing');
    assert.match(code, /"([A-Za-z0-9+/=]{80,})"/, 'payload blob missing');
    // nothing readable in the clear: no dispatch, no table-literal opcode map,
    // no classic string-array (base64 alphabet has no spaces, so these
    // patterns cannot match inside the blob either)
    assert.ok(!/elseif op ==/.test(code), 'dispatch chain leaked');
    assert.ok(!/local\s+\w+\s*=\s*\{\s*\[\d+\]\s*=/.test(code), 'static opcode table found');
    assert.ok(!/local\s+\w+\s*=\s*\{\s*"[^"]*",\s*"[^"]*",\s*"[^"]*"/.test(code), 'string-array found');
  });
});

describe('VM dispatch (emitChunk)', () => {
  test('BST interval dispatch — random-pivot tree, not a linear chain', () => {
    const fns = [{ name: 'f0', salt: 13, compiled: { code: [[0, 0, 0, 0]], K: [], nregs: 4 } }];
    const { runtime } = emitChunk(fns, { seed: 0xBEEF });
    assert.match(runtime, /if op <= \d+ then/, 'BST interior node missing');
    assert.doesNotMatch(runtime, /elseif op ==/, 'linear if/elseif chain leaked');
    assert.match(runtime, /local function _bad/, 'hoisted leaf fallback missing');
    assert.match(runtime, /else _bad\(op\) end/, 'leaves must fall through to _bad(op)');
  });

  test('BST dispatch executes: LOADK+RET through the tree, license-gated', () => {
    // tiny compiled fn: LOADK R[1]=K[1]; RET R[1]  (canonical op ids)
    const fns = [{ name: 'f0', salt: 13, compiled: { code: [[0, 1, 0, 0], [27, 1, 2, 0]], K: [{ kind: 'f', val: 42 }], nregs: 4 } }];
    const { runtime, parts } = emitChunk(fns, { seed: 0xBEEF });
    const src = parts + runtime + 'local r = _vm({0,0,0,0}, f0__K, f0__B)\nif r then print(r) end\n';
    const out = runLua('_G._FF_LIC = 1\n' + src);
    assert.ok(out.ok, out.error);
    assert.equal(out.output.trim(), '42');
    // without license → _vm returns nil → limbo (no output)
    const off = runLua(src);
    assert.ok(off.ok, off.error);
    assert.equal(off.output.trim(), '');
  });
});

describe('sdk-lua', () => {
  const ffSrc = fs.readFileSync(path.join(ROOT, 'packages/sdk-lua/src/ff.lua'), 'utf8');

  // real key + salts from core
  let saltHex, hwidSaltHex, goodKey, badChkKey;
  before(async () => {
    const { generateKey } = await import('../../packages/core/src/keyfmt.js');
    saltHex = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('hex');
    hwidSaltHex = Buffer.from(Array.from({ length: 32 }, (_, i) => 200 - i)).toString('hex');
    goodKey = generateKey({ prefix: 'FOX', salt: Buffer.from(saltHex, 'hex') }).key; // salt = raw bytes (server BLOB convention)
    badChkKey = goodKey.slice(0, -1) + (goodKey.endsWith('A') ? 'B' : 'A');
  });

  function runFf(body, opts = {}) {
    const io = opts.memoryIo
      ? `
        local store = {}
        local memio = {
          read = function(p) return store[p] end,
          write = function(p, d) store[p] = d return true end,
          _store = store,
        }`
      : '';
    const src = [
      ffSrc,
      opts.memoryIo ? io : '',
      `local FF = ... or load(${JSON.stringify('return ' + 'nil')})`,
      opts.memoryIo ? 'FF.validate_io_test = true' : '',
      body,
    ].join('\n');
    // simpler: execute ff.lua as chunk returning FF via dostring capture
    return null;
  }

  // Direct approach: load ff.lua, then run body with FF in scope
  function luaWithFf(body, { memoryIo = false } = {}) {
    const ioSetup = memoryIo
      ? `local __store = {}\nlocal __io = { read = function(p) return __store[p] end, write = function(p,d) __store[p]=d return true end }`
      : 'local __io = nil';
    // ff.lua ends with `return FF` — must be last statement of ITS chunk:
    // wrap module in an IIFE so the test body can follow
    const ffMod = ffSrc.replace(/return FF\s*$/, 'return FF\nend)()');
    const wrapped = `local FF = (function()\n${ffMod}\n${ioSetup}\n${body}`;
    return runLua(wrapped);
  }

  test('sha256 known vector (empty + abc)', () => {
    const r = luaWithFf(`
      local h = FF._internal.sha256
      print(h("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
      print(h("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    `);
    assert.equal(r.error, null, r.error);
    assert.equal(r.output, 'true\ntrue\n');
  });

  test('hmac-sha256 RFC 4231 vector', () => {
    const r = luaWithFf(`
      local key = string.char(0x0b):rep(20)
      local mac = FF._internal.hmac_sha256(key, "Hi There")
      print(mac == "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7")
    `);
    assert.equal(r.error, null, r.error);
    assert.equal(r.output, 'true\n');
  });

  test('precheck accepts real key, rejects tampered checksum', () => {
    const r = luaWithFf(`
      local ok, res = FF._internal.precheck_key(${JSON.stringify(goodKey)}, "${saltHex}")
      print(ok, res and res.prefix)
      local ok2, why = FF._internal.precheck_key(${JSON.stringify(badChkKey)}, "${saltHex}")
      print(ok2, why)
      local ok3, why3 = FF._internal.precheck_key("GARBAGE", "${saltHex}")
      print(ok3, why3)
    `);
    assert.equal(r.error, null, r.error);
    assert.equal(r.output, 'true\tFOX\nfalse\tHMAC_CHECK_FAILED\nfalse\tINVALID_FORMAT\n');
  });

  test('validate: cache roundtrip + clock rollback + tamper wipe', () => {
    const r = luaWithFf(`
      local cfg = {
        slug = "demo", checkSalt = "${saltHex}", hwidSalt = "${hwidSaltHex}",
        io = __io, cachePath = "c1",
        transport = function(ctx)
          return { key = ctx.key, exp = 9999999999999, iat = ctx.now, nonce = "n1" }
        end,
      }
      local ok, res, how = FF.validate(cfg, { key = ${JSON.stringify(goodKey)}, now = 1000000 })
      print(ok, how, _FF_LIC)
      -- second call with transport disabled → cache hit
      cfg.transport = nil
      local ok2, res2, how2 = FF.validate(cfg, { key = ${JSON.stringify(goodKey)}, now = 1000001 })
      print(ok2, how2, res2.key == ${JSON.stringify(goodKey)})
      -- clock rollback → cache rejected (transport nil, allowOffline nil → TRANSPORT_REQUIRED)
      local ok3, why3 = FF.validate(cfg, { key = ${JSON.stringify(goodKey)}, now = 1 })
      print(ok3, why3)
      -- wrong key → precheck fails before anything
      local ok4, why4 = FF.validate(cfg, { key = "FOX-0000000000000000-00000000", now = 1000002 })
      print(ok4, why4)
    `, { memoryIo: true });
    assert.equal(r.error, null, r.error);
    assert.equal(r.output,
      'true\tonline\t1\ntrue\tcache\ttrue\nfalse\tTRANSPORT_REQUIRED\nfalse\tHMAC_CHECK_FAILED\n');
  });

  test('cache tamper → rejected (HMAC fail)', () => {
    const r = luaWithFf(`
      local cfg = {
        slug = "demo", checkSalt = "${saltHex}", hwidSalt = "${hwidSaltHex}",
        io = __io, cachePath = "c2",
        transport = function(ctx)
          return { key = ctx.key, exp = 9999999999999, iat = ctx.now, nonce = "n1" }
        end,
      }
      FF.validate(cfg, { key = ${JSON.stringify(goodKey)}, now = 1000000 })
      -- attacker flips a byte in sealed payload
      local raw = __io.read("c2")
      local ph = raw:match("^FFC2|([0-9A-Fa-f]+)|")
      local flipped = ph:sub(1, 1) == "4" and ("5" .. ph:sub(2)) or ("4" .. ph:sub(2))
      __io.write("c2", "FFC2|" .. flipped .. "|" .. raw:match("|([0-9A-Fa-f]+)$"))
      cfg.transport = nil
      local ok, why = FF.validate(cfg, { key = ${JSON.stringify(goodKey)}, now = 1000001 })
      print(ok, why)
    `, { memoryIo: true });
    assert.equal(r.error, null, r.error);
    assert.equal(r.output, 'false\tTRANSPORT_REQUIRED\n');
  });

  test('key v2 (CHK16) generate + precheck + tamper reject', async () => {
    const { generateKey, precheckKey } = await import('../../packages/core/src/keyfmt.js');
    const v2 = generateKey({ prefix: 'FOX', salt: Buffer.from(saltHex, 'hex'), version: 2 });
    assert.match(v2.key, /^FOX-[0-9A-F]{16}-[0-9A-F]{16}$/);
    assert.equal(precheckKey(v2.key, Buffer.from(saltHex, 'hex')).ok, true);
    assert.equal(precheckKey(v2.key, Buffer.from(saltHex, 'hex')).version, 2);
    // sdk-lua phải chấp nhận v2
    const r = luaWithFf(`
      local ok, info = FF._internal.precheck_key(${JSON.stringify(v2.key)}, "${saltHex}")
      print(ok, info and info.version)
      local ok2, why = FF._internal.precheck_key(${JSON.stringify(v2.key.slice(0, -4) + '0000')}, "${saltHex}")
      print(ok2, why)
    `);
    assert.equal(r.error, null, r.error);
    assert.equal(r.output, 'true\t2\nfalse\tHMAC_CHECK_FAILED\n');
  });

  test('cache tamper x3 → LOCKED during cooldown, clears after', () => {
    const r = luaWithFf(`
      local K = ${JSON.stringify(goodKey)}
      local cfg = {
        slug = "demo", checkSalt = "${saltHex}", hwidSalt = "${hwidSaltHex}",
        io = __io, cachePath = "c3", allowOffline = false,
      }
      local t0 = 1000000
      for i = 1, 3 do
        -- re-seal a fresh cache (offline grant), then tamper its ciphertext
        cfg.allowOffline = true
        FF.validate(cfg, { key = K, now = t0 + i * 10 })
        cfg.allowOffline = false
        local raw = __io.read("c3")
        local ph = raw:match("^FFC2|([0-9A-Fa-f]+)|")
        local flipped = ph:sub(1, 1) == "4" and ("5" .. ph:sub(2)) or ("4" .. ph:sub(2))
        __io.write("c3", "FFC2|" .. flipped .. "|" .. raw:match("|([0-9A-Fa-f]+)$"))
        FF.validate(cfg, { key = K, now = t0 + i * 10 + 1 })
      end
      -- 4th attempt during cooldown → LOCKED
      local okL, whyL = FF.validate(cfg, { key = K, now = t0 + 40 })
      print(okL, whyL)
      -- cooldown elapsed → lock clears, fail-closed (no cache → transport required)
      __io.write("c3.lock", "3|" .. tostring(t0))
      local ok2, why2 = FF.validate(cfg, { key = K, now = t0 + 60000 })
      print(ok2, why2)
    `, { memoryIo: true });
    assert.equal(r.error, null, r.error);
    assert.equal(r.output, 'false\tLOCKED\nfalse\tTRANSPORT_REQUIRED\n');
  });

  test('hwid stable across calls (persisted)', () => {
    const r = luaWithFf(`
      local cfg = { slug = "d", checkSalt = "${saltHex}", hwidSalt = "${hwidSaltHex}", io = __io, hwidPath = "h1" }
      local a = FF.hwid(cfg)
      local b = FF.hwid(cfg)
      print(#a == 64, a == b)
    `, { memoryIo: true });
    assert.equal(r.error, null, r.error);
    assert.equal(r.output, 'true\ttrue\n');
  });
});
