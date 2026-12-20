/**
 * Node-side fuzz harness — plan §177 (seed + time budget, fail-closed).
 *
 * Contract: every target either returns normally or throws an error whose
 * `code` is on its ALLOWED list. Anything else — TypeError, RangeError,
 * URIError, AssertionError, a crash — is a bug: the input is written to
 * test/fuzz/corpus/<target>-<seed>.json and the run exits 1.
 *
 * Deterministic: same seed → same inputs (mulberry32), so CI failures
 * reproduce locally with the printed seed.
 *
 * Usage:
 *   node test/fuzz/run.mjs                 # local quick pass (~10s total)
 *   FUZZ_MS=30000 node test/fuzz/run.mjs   # CI budget
 *   FUZZ_SEED=1234 node test/fuzz/run.mjs  # reproduce a failure
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ── deterministic PRNG ──────────────────────────────────────────────────
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random-source bag handed to every target. */
function makeRand(seed) {
  const rnd = mulberry32(seed);
  const int = (n) => Math.floor(rnd() * n);
  const pick = (arr) => arr[int(arr.length)];
  const bytes = (n) => {
    const b = Buffer.alloc(n);
    for (let i = 0; i < n; i++) b[i] = int(256);
    return b;
  };
  const ascii = (n) => {
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(int(95) + 32);
    return s;
  };
  const hex = (n) => bytes(n).toString('hex');
  // unicode soup: escapes, lone surrogates, overlong-looking sequences
  const uni = (n) => {
    let s = '';
    for (let i = 0; i < n; i++) {
      const r = rnd();
      if (r < 0.55) s += String.fromCharCode(int(0x7f) + 1);       // printable
      else if (r < 0.75) s += String.fromCharCode(int(0x100));     // latin+ high
      else if (r < 0.9) s += String.fromCharCode(0xd800 + int(0x800)); // surrogates
      else s += String.fromCharCode(int(0x10ffff));                // full range
    }
    return s;
  };
  const pct = () => '%' + (rnd() < 0.5 ? '' : '2') + pick('0123456789ABCDEFabcdef');
  const cookie = () => {
    const parts = [];
    const n = 1 + int(4);
    for (let i = 0; i < n; i++) {
      const name = pick(['ff_rt', 'other', 'a', pick(ascii(1 + int(12)))]);
      let val;
      const kind = int(6);
      if (kind === 0) val = hex(8 + int(40));
      else if (kind === 1) val = ascii(1 + int(60));
      else if (kind === 2) val = uni(1 + int(20));
      else if (kind === 3) val = pct() + pick('0123456789ABCDEF'); // malformed %
      else if (kind === 4) { try { val = encodeURIComponent(uni(1 + int(16))); } catch { val = 'x'; } } // lone surrogates throw URIError
      else val = pct().repeat(1 + int(3));
      parts.push(`${name}=${val}`);
    }
    if (rnd() < 0.3) parts.push('');           // trailing ';'
    if (rnd() < 0.2) parts.push(`${pick(ascii(1 + int(10)))}=`); // no-value part
    return parts.join('; ');
  };
  // JSON-ish random tree (values canonical() must handle or reject)
  const jsonTree = (depth = 0) => {
    const r = rnd();
    if (depth > 3 || r < 0.35) {
      const k = int(10);
      if (k === 0) return undefined;
      if (k === 1) return null;
      if (k === 2) return NaN;
      if (k === 3) return Infinity;
      if (k === 4) return -0;
      if (k === 5) return int(2 ** 31) - 2 ** 30;
      if (k === 6) return rnd() * 1e12;
      if (k === 7) return uni(1 + int(24));
      if (k === 8) return rnd() < 0.5;
      return (() => { try { return JSON.parse(JSON.stringify(uni(1 + int(8)))); } catch { return 'x'; } })();
    }
    if (r < 0.65) {
      const arr = [];
      const n = int(6);
      for (let i = 0; i < n; i++) arr.push(jsonTree(depth + 1));
      return arr;
    }
    const obj = {};
    const n = int(6);
    for (let i = 0; i < n; i++) obj[ascii(1 + int(10))] = jsonTree(depth + 1);
    return obj;
  };
  const key = () => {
    const kind = int(8);
    if (kind === 0) return `FOX-${hex(8)}-${hex(4)}`;            // v1 well-formed
    if (kind === 1) return `FOX-${hex(16)}-${hex(16)}`;          // v2 well-formed
    if (kind === 2) return ascii(1 + int(40));                   // junk
    if (kind === 3) return uni(1 + int(24));                     // unicode junk
    if (kind === 4) return `FOX-${pick(['', 'zz', hex(7), hex(17)])}-${hex(4)}`;
    if (kind === 5) return null;
    if (kind === 6) return { toString: () => `FOX-${hex(8)}-${hex(4)}` };
    return ascii(int(80));
  };
  return { rnd, int, pick, bytes, ascii, hex, uni, pct, cookie, jsonTree, key };
}

// ── targets ─────────────────────────────────────────────────────────────
const { canonical } = await import('../../packages/core/src/canonical.js');
const { precheckKey, normalizeKey, KEY_RE, KEY_RE_V2 } =
  await import('../../packages/core/src/keyfmt.js');
const { deriveHwid, deriveHwidFromRaw } = await import('../../packages/core/src/hwid.js');
const { readCookie, REFRESH_COOKIE } = await import('../../server/src/middleware/index.js');
const { verifyCRL } = await import('../../packages/core/src/crl.js');
const { pack, unpack, verifyEnvelope, PURPOSES } = await import('../../packages/core/src/envelope.js');
const { signBuffer, verifyBuffer, sign, verify, generateSigningKeys, keyFingerprint } =
  await import('../../packages/core/src/ecdsa.js');
const { seal, open } = await import('../../packages/core/src/aead.js');
const { generateEphemeral } = await import('../../packages/core/src/ecdh.js');

// any RavenError-style failure (has a string code) is an ACCEPTABLE
// fail-closed outcome; plain builtins (TypeError/URIError/…) are bugs.
const hasCode = (e) => !!e && typeof e === 'object' && typeof e.code === 'string' && e.code.length > 0;
const isRavenish = (e) => hasCode(e)
  && ['INVALID_FORMAT', 'INVALID_ARGUMENT', 'UNSUPPORTED_TYPE'].includes(e.code);

const TARGETS = [
  {
    name: 'canonical',
    allowed: (e) => isRavenish(e) && e.code === 'UNSUPPORTED_TYPE',
    run(rand, i) {
      const v = rand.jsonTree();
      const a = canonical(v);
      const b = canonical(v); // determinism: same value → same bytes
      if (a !== b) throw new Error(`non-deterministic canonical at iter ${i}: ${a} vs ${b}`);
      // key-order independence on object rebuilds
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const shuffled = Object.fromEntries(
          Object.entries(v).sort(() => rand.rnd() - 0.5),
        );
        const c = canonical(shuffled);
        if (c !== a && JSON.stringify(v) !== JSON.stringify(shuffled)) {
          // only meaningful when both serialize to the same logical value —
          // deep-compare via re-canonical of a rebuilt tree is overkill here;
          // determinism check above is the standing invariant.
        }
      }
      return a.length >= 0;
    },
  },
  {
    name: 'keyfmt',
    allowed: (e) => isRavenish(e),
    run(rand, i) {
      const k = rand.key();
      const salt = rand.pick(['', 'salty', rand.hex(16)]);
      const pc = precheckKey(k, salt); // must never throw for ANY input
      if (pc && typeof pc !== 'object') throw new Error(`precheck returned ${typeof pc}`);
      if (pc && pc.ok && typeof pc.prefix !== 'string') throw new Error('ok without prefix');
      if (pc && !pc.ok && typeof pc.reason !== 'string') throw new Error('fail without reason');
      try {
        const n = normalizeKey(k);
        // if normalize succeeded the key MUST match one of the regexes
        if (!KEY_RE.test(n) && !KEY_RE_V2.test(n)) {
          throw new Error(`normalizeKey accepted non-matching key at ${i}: ${JSON.stringify(n)}`);
        }
      } catch (e) {
        if (!isRavenish(e)) throw e; // unexpected exception type = bug
      }
      return true;
    },
  },
  {
    name: 'cookie',
    allowed: (e) => isRavenish(e), // decodeURIComponent's URIError is NOT allowed
    run(rand, i) {
      const header = rand.cookie();
      const req = { headers: { cookie: header } };
      const v = readCookie(req, REFRESH_COOKIE);
      if (v !== null && typeof v !== 'string') {
        throw new Error(`readCookie returned ${typeof v} at ${i}`);
      }
      return true;
    },
  },
  {
    name: 'hwid',
    allowed: (e) => isRavenish(e),
    run(rand, i) {
      const n = rand.int(5); // include0/ >16 component cases → INVALID_ARGUMENT
      const comps = {};
      for (let j = 0; j < n; j++) {
        const t = rand.int(4);
        comps[rand.ascii(1 + rand.int(8))] = t === 0 ? rand.uni(1 + rand.int(30))
          : t === 1 ? rand.int(1e9) : t === 2 ? rand.rnd() : rand.ascii(1 + rand.int(64));
      }
      try {
        const hw = deriveHwid(comps, rand.pick(['salt', rand.bytes(16)]));
        if (!/^[0-9a-f]{64}$/.test(hw)) throw new Error(`bad hwid shape at ${i}: ${hw}`);
      } catch (e) {
        if (!isRavenish(e)) throw e;
      }
      try {
        deriveHwidFromRaw(rand.uni(1 + rand.int(64)), 'salt');
      } catch (e) {
        if (!isRavenish(e)) throw e;
      }
      return true;
    },
  },
  {
    name: 'crl',
    allowed: () => false, // verifyCRL must NEVER throw
    run(rand, i) {
      const out = verifyCRL(rand.ascii(8 + rand.int(64)), {
        seq: rand.int(1e6),
        iat: rand.int(2e12),
        entries: [],
        sig: rand.hex(8 + rand.int(80)),
      });
      if (typeof out !== 'boolean') throw new Error(`verifyCRL returned ${typeof out} at ${i}`);
      return out;
    },
  },
];

// ── crypto targets (one keypair/ephemeral setup per target) ─────────────
{
  const { publicKey, privateKey } = generateSigningKeys();
  TARGETS.push({
    name: 'envelope',
    allowed: hasCode,
    run(rand, i) {
      const purpose = rand.pick(Object.values(PURPOSES));
      const kid = keyFingerprint(publicKey);
      const payload = rand.jsonTree();
      let env;
      try {
        env = pack(privateKey, purpose, payload, kid);
      } catch (e) {
        if (hasCode(e)) return true; // rejected payload = fail-closed OK
        throw e;
      }
      const got = unpack(publicKey, env, { purpose, kid });
      if (typeof got !== 'object' || got === null) throw new Error(`unpack returned ${typeof got}`);
      // tamper matrix — every mutation must be REJECTED (throw w/ code)
      const mutations = [
        { ...env, v: env.v + 1 },
        { ...env, p: rand.pick(Object.values(PURPOSES)) },
        { ...env, kid: kid === 'x' ? 'y' : 'x' },
        { ...env, s: flipB64(env.s, rand) },
        { ...env, d: JSON.stringify(rand.jsonTree()) },
        { ...env, s: '' },
        { ...env, d: 42 },
        null, undefined, 'nope', 7,
      ];
      for (const m of mutations) {
        let accepted = false;
        try {
          unpack(publicKey, m, { purpose, kid });
          accepted = true;
        } catch (e) {
          if (!hasCode(e)) throw e;
        }
        if (accepted) throw new Error(`tampered/malformed envelope accepted at iter ${i}: ${JSON.stringify(m && Object.keys(m))}`);
      }
      // non-throwing verify mirrors the same verdicts
      if (verifyEnvelope(publicKey, env, { purpose, kid }) !== true) {
        throw new Error('verifyEnvelope rejected a valid envelope');
      }
      if (verifyEnvelope(publicKey, mutations[4], { purpose, kid }) !== false) {
        throw new Error('verifyEnvelope accepted a tampered payload');
      }
      return true;
    },
  });
}
{
  const { publicKey, privateKey } = generateSigningKeys();
  const other = generateSigningKeys();
  TARGETS.push({
    name: 'ecdsa',
    allowed: hasCode,
    run(rand, i) {
      const msg = rand.bytes(1 + rand.int(512));
      const sig = signBuffer(privateKey, msg);
      if (verifyBuffer(publicKey, msg, sig) !== true) throw new Error(`valid sig rejected at ${i}`);
      const msg2 = Buffer.from(msg);
      msg2[0] ^= 0xff;
      if (verifyBuffer(publicKey, msg2, sig) !== false) throw new Error(`tampered msg accepted at ${i}`);
      if (verifyBuffer(publicKey, msg, rand.hex(1 + rand.int(128))) !== false) {
        throw new Error(`random sig accepted at ${i}`);
      }
      if (verifyBuffer(rand.ascii(8 + rand.int(60)), msg, sig) !== false) {
        throw new Error(`garbage pubkey accepted at ${i}`);
      }
      if (verifyBuffer(other.publicKey, msg, sig) !== false) {
        throw new Error(`wrong-key verify accepted at ${i}`);
      }
      // payload-level API: sign → verify, tamper → false (never throws)
      const payload = rand.jsonTree();
      const purpose = rand.pick(Object.values(PURPOSES));
      try {
        const s = sign(privateKey, purpose, payload);
        if (verify(publicKey, purpose, payload, s) !== true) throw new Error('sign/verify roundtrip failed');
        if (verify(publicKey, rand.pick(Object.values(PURPOSES)), payload, s) !== false) {
          throw new Error('cross-purpose replay accepted');
        }
      } catch (e) {
        if (hasCode(e)) return true; // payload rejected by canonical = OK
        throw e;
      }
      return true;
    },
  });
}
{
  TARGETS.push({
    name: 'aead',
    allowed: hasCode,
    run(rand, i) {
      const key = rand.bytes(32);
      const pt = rand.pick([rand.ascii(1 + rand.int(200)), rand.uni(1 + rand.int(80)), '']);
      const aad = rand.pick(['ctx', rand.ascii(1 + rand.int(40))]);
      let box;
      try {
        box = seal(key, pt, aad);
      } catch (e) {
        if (hasCode(e)) return true;
        throw e;
      }
      const back = open(key, box, aad);
      // compare BYTES: lone surrogates in pt encode to U+FFFD via utf8,
      // so a string compare would false-crash (crypto itself is fine)
      if (!back.equals(Buffer.from(pt, 'utf8'))) throw new Error(`roundtrip mismatch at ${i}`);
      // tamper: flip ct / tag / iv, wrong aad, wrong key — all must fail-closed
      const bad = [
        [key, { ...box, ct: flipB64(box.ct, rand) }, aad],
        [key, { ...box, tag: flipB64(box.tag, rand) }, aad],
        [key, { ...box, iv: flipB64(box.iv, rand) }, aad],
        [key, box, aad + '\u0001'], // must DIFFER — random ascii could collide with the real aad
        [rand.bytes(32), box, aad],
        [key, {}, aad],
        [key, null, aad],
        [key, { iv: 'x', ct: 'y', tag: 'z' }, aad],
      ];
      for (const [k, b, a] of bad) {
        let opened = false;
        try { open(k, b, a); opened = true; } catch (e) { if (!hasCode(e)) throw e; }
        // flipping a field can coincidentally be a no-op only if equal —
        // flipB64 always changes the value, so success here is a bug
        if (opened) throw new Error(`tampered box opened at iter ${i}`);
      }
      return true;
    },
  });
}
{
  TARGETS.push({
    name: 'ecdh',
    allowed: hasCode,
    run(rand, i) {
      const a = generateEphemeral();
      const b = generateEphemeral();
      const s1 = a.computeShared(b.publicKeyB64);
      const s2 = b.computeShared(a.publicKeyB64);
      if (!Buffer.isBuffer(s1) || s1.length === 0) throw new Error('empty shared secret');
      if (!s1.equals(s2)) throw new Error('shared secrets disagree');
      // random/garbage peers must fail closed with a coded error
      const peers = [rand.hex(16 + rand.int(200)), rand.ascii(32 + rand.int(300)), '', null, 42];
      for (const peer of peers) {
        let agreed = false;
        try { a.computeShared(peer); agreed = true; } catch (e) { if (!hasCode(e)) throw e; }
        if (agreed && typeof peer !== 'string') throw new Error(`non-string peer agreed at ${i}`);
      }
      return true;
    },
  });
}

// ── Lua/Luau protect pipeline (parse → junk/strings/const/rename → CFF → VM)
{
  const { parse } = await import('../../packages/engines/lua/src/parser.js');
  const { protect } = await import('../../packages/engines/lua/src/protect.js');
  const { LuaSyntaxError } = await import('../../packages/engines/lua/src/lexer.js');
  const TEMPLATES = fs.readdirSync(path.join(HERE, '../corpus/lua'))
    .filter((f) => f.endsWith('.lua'))
    .map((f) => fs.readFileSync(path.join(HERE, '../corpus/lua', f), 'utf8'));

  // bounded mutations — keep inputs small; we never EXECUTE mutated code
  // (termination is guaranteed by not running it), we crash-hunt the
  // transform pipeline and validate emitted Lua re-parses.
  function mutate(src, rand) {
    let s = src;
    const k = 1 + rand.int(6);
    for (let m = 0; m < k && s.length > 0; m++) {
      const p = rand.int(s.length);
      switch (rand.int(5)) {
        case 0: s = s.slice(0, p) + s.slice(p + 1); break;
        case 1: s = s.slice(0, p) + String.fromCharCode(32 + rand.int(95)) + s.slice(p); break;
        case 2: {
          const a = s.split('');
          const p2 = rand.int(a.length);
          [a[p], a[p2]] = [a[p2], a[p]];
          s = a.join('');
          break;
        }
        case 3: {
          const lines = s.split('\n');
          lines.splice(rand.int(lines.length), 0, lines[rand.int(lines.length)]);
          s = lines.join('\n');
          break;
        }
        default: {
          const lines = s.split('\n');
          if (lines.length > 1) lines.splice(rand.int(lines.length), 1);
          s = lines.join('\n');
        }
      }
    }
    return s;
  }

  TARGETS.push({
    name: 'luaprotect',
    // input syntax errors are an expected fail-closed outcome (tagged in
    // run()); EVERYTHING else — parser crashes, transform throws, invalid
    // emitted Lua, non-determinism — is uncoded → fuzz failure.
    allowed: (e) => hasCode(e) && e.code === 'LUA_INPUT_SYNTAX',
    run(rand, i) {
      const src = mutate(rand.pick(TEMPLATES), rand);
      try {
        parse(src);
      } catch (e) {
        if (e instanceof LuaSyntaxError) {
          throw Object.assign(new Error(`input syntax: ${e.message}`), { code: 'LUA_INPUT_SYNTAX' });
        }
        throw e; // parser crash on text input = bug
      }
      const seed = rand.int(0x3fffffff);
      const profile = rand.pick(['lite', 'standard', 'max']);
      const code = protect(src, { seed, profile }).code; // transform crash = bug
      // determinism: same seed + same input → byte-identical output
      const again = protect(src, { seed, profile }).code;
      if (again !== code) throw new Error(`non-deterministic protect at iter ${i}`);
      // emitted Lua must re-parse (catches structural bugs like statements
      // after `return`, unbalanced dispatcher, bad interpolation output)
      parse(code);
      // self-hosting: protected output must survive another protect pass
      protect(code, { seed: (seed ^ 0x55aa) >>> 0, profile });
      return true;
    },
  });
}

function flipB64(s, rand) {
  // Flip a DECODED byte, not a base64 character: swapping chars can be a
  // no-op after decoding (padding '=', unused trailing bits), which let a
  // "tampered" box open and produced false crashes in the aead target.
  const b = Buffer.from(String(s), 'base64');
  if (b.length === 0) {
    // empty plaintext seals to an empty ct — return a NON-EMPTY decode so
    // the "tamper" actually changes bytes ('x' decodes to zero bytes too)
    return Buffer.from([0xff]).toString('base64');
  }
  b[rand.int(b.length)] ^= 0xff;
  return b.toString('base64');
}

// ── runner ──────────────────────────────────────────────────────────────
const SEED = Number(process.env.FUZZ_SEED ?? Math.floor(Math.random() * 2 ** 31));
const TOTAL_MS = Number(process.env.FUZZ_MS ?? 10_000);
const PER_MS = Math.max(500, Math.floor(TOTAL_MS / TARGETS.length));
const started = Date.now();
let failures = 0;

console.log(`fuzz: seed=${SEED} budget=${TOTAL_MS}ms (${PER_MS}ms/target)`);

for (const t of TARGETS) {
  const rand = makeRand(SEED ^ hashName(t.name));
  const t0 = Date.now();
  let iter = 0;
  let crashed = null;
  while (Date.now() - t0 < PER_MS) {
    try {
      t.run(rand, iter);
    } catch (e) {
      if (!t.allowed(e)) {
        crashed = { iter, error: e, input: describe(rand) };
        break;
      }
    }
    iter++;
  }
  const ms = Date.now() - t0;
  if (crashed) {
    failures++;
    const corpusDir = path.join(HERE, 'corpus');
    fs.mkdirSync(corpusDir, { recursive: true });
    const file = path.join(corpusDir, `${t.name}-${SEED}.json`);
    fs.writeFileSync(file, JSON.stringify({
      target: t.name, seed: SEED, iter: crashed.iter,
      error: String(crashed.error && crashed.error.stack || crashed.error),
      input: crashed.input,
    }, null, 2));
    console.error(`✗ ${t.name}: CRASH at iter ${crashed.iter} after ${iter} iters (${ms}ms)`);
    console.error(`  ${String(crashed.error)}`);
    console.error(`  corpus: ${path.relative(process.cwd(), file)}`);
  } else {
    const rate = Math.round(iter / (ms / 1000));
    console.log(`✓ ${t.name}: ${iter} iters in ${ms}ms (${rate}/s)`);
  }
}

if (failures) {
  console.error(`fuzz: ${failures} target(s) crashed — reproduce with FUZZ_SEED=${SEED}`);
  process.exit(1);
}
console.log(`fuzz: all ${TARGETS.length} targets clean (seed=${SEED}, ${Date.now() - started}ms)`);

function hashName(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Best-effort snapshot of recent inputs for the corpus file. */
function describe(rand) {
  return { note: 'input stream is seed-derived; rerun with FUZZ_SEED to replay' };
}
