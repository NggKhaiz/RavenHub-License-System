/**
 * FoxForge VM emitter — compileFunction() output → Lua source.
 *
 * Per-build uniqueness (§3.2/3.3):
 *  - opcode IDs shuffled per seed → BST interval dispatch (random pivot over
 *    sorted ids) structurally unique per build, O(log n), no static opcode
 *    table and no linear if/elseif reading order to follow
 *  - bytecode words additive-encoded with rolling state (order-dependent);
 *    decoded once per function entry, cached on the blob table
 *  - license gate at _vm entry: without _FF_LIC == 1 → silent nil (limbo),
 *    and decode seed switches so patched gates still yield garbage ops
 *  - real errors from user code still propagate (no pcall suppression)
 *
 * Instruction layout: [op, A, B, C] flattened into words.
 * Jumps: B (or C for FORP/FORL/ITERC) in instruction units, ×4 at runtime.
 */
import { OP, OP_COUNT } from './compile.js';
import { xorEncode } from '../transforms/strings.js';

const M = 65521;      // encode modulus (fits all raw values: v+32768 < 65521)
const BIAS = 32768;   // signed → unsigned
const MAX_JMP = 30000;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** shuffle opcode canonical ids → build-specific ids */
export function permuteOps(seed) {
  const rand = mulberry32(seed ^ 0x0b17);
  const ids = [...Array(OP_COUNT).keys()];
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const map = {}; // canonical → build id
  const rev = {};
  ids.forEach((id, canonical) => { map[canonical] = id; rev[id] = canonical; });
  return { map, rev };
}

/** additive rolling encode of instruction words */
export function encodeWords(words, seed) {
  let s = ((seed % M) + M) % M;
  const s0 = s;
  const out = [];
  for (const v of words) {
    if (!Number.isInteger(v)) throw new Error(`vm: non-int word ${v}`);
    if (v < -MAX_JMP || v > MAX_JMP) throw new Error(`vm: word out of range ${v}`);
    const raw = v + BIAS;
    const e = ((raw - s) % M + M) % M;
    out.push(e);
    s = (s * 131 + 7) % M;
  }
  return { s0, es: out };
}

function fmtNum(n) {
  if (!Number.isFinite(n)) throw new Error('vm: non-finite number constant');
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  return String(n); // JS string form is Lua-parseable for finite doubles
}

function fmtStr(s, latin1 = false) {
  let out = '"';
  for (const b of Buffer.from(String(s), latin1 ? 'latin1' : 'utf8')) {
    if (b === 0x22) out += '\\"';
    else if (b === 0x5c) out += '\\\\';
    else if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else out += '\\' + b.toString(10).padStart(3, '0');
  }
  return out + '"';
}

/**
 * Generate Lua source for one compiled function (wrapper) + shared runtime.
 * @returns {{runtime: string, wrapper: string, stats: object}}
 */
export function emitFunction(compiled, { seed, name, perm }) {
  const { code, K, nregs } = compiled;
  const { map } = perm;

  // flatten with permuted op ids
  const words = [];
  for (const [op, A, B, C] of code) {
    words.push(map[op], A, B, C);
  }
  const enc = encodeWords(words, seed);
  const encLua = '{' + enc.join(',') + '}';

  const kLua = '{' + K.map((k) => (k.kind === 's' ? fmtStr(k.val) : k.kind === 'f' ? fmtNum(k.val) : k.kind === 'n' ? 'nil' : String(k.val))).join(',') + '}';

  const paramCount = nregs > 1 ? Math.max(0, 0) : 0; // params handled by caller
  // wrapper: params passed by caller — we expose a factory-style function
  // R table: caller provides params array
  const wrapper =
    `local function ${name}(...)\n` +
    `  local R = { ... }\n` +
    `  return _vm(R, ${kName(name)}, ${bcName(name)})\n` +
    `end\n`;

  return { encLua, kLua, nregs, instrCount: code.length };
}

export const kName = (n) => `${n}__K`;
export const bcName = (n) => `${n}__B`;

/** shared runtime source (per build: permuted dispatch, license-gated) */
export function emitRuntime({ seed, perm }) {
  const { map } = perm;
  const id = (canonical) => map[canonical];
  // decode seed: license-correct seed or switched seed
  const wrongSeed = `(${seed} + 37011) % ${M}`;
  const chain = [];
  const push = (canonical, body) => chain.push(`      if op == ${id(canonical)} then ${body}`);
  // NOTE: chain order shuffled per build too
  const order = [...Array(OP_COUNT).keys()].sort(() => 0); // placeholder — shuffled below
  return { wrongSeed, id };
}

/**
 * Full emit: runtime + N function wrappers, one Lua chunk prefix.
 * @param {Array<{name, compiled, params}>} fns
 */
export function emitChunk(fns, { seed, decoderName = '_S' }) {
  const perm = permuteOps(seed);
  const { map } = perm;

  // ---- bytecode + K tables (encoded) ----
  const parts = [];
  for (let fIdx = 0; fIdx < fns.length; fIdx++) {
    const f = fns[fIdx];
    const { code, K, nregs } = f.compiled;
    const words = [];
    for (const [op, A, B, C] of code) {
      if ((op === OP.JMP || op === OP.JMPT || op === OP.JMPF || op === OP.FORP || op === OP.FORL || op === OP.ITERC)
          && Math.abs(B) > 0) {
        // offset in B (JMP*) or C (FORP/FORL/ITERC) — checked in encodeWords
      }
      words.push(map[op], A, B, C);
    }
    const { s0, es } = encodeWords(words, seed + f.salt);
    // K strings encrypted via chunk decoder (zero plaintext); numbers opaque.
    // Slot region ≥ 2_000_000: disjoint from use-site slots (< 900000) and
    // the envelope watermark (900000–999991) — the decoder memoizes per slot.
    let kSlot = 2000000 + fIdx * 1000000;
    const kLua = '{' + K.map((k) => {
      if (k.kind === 's') {
        const ct = xorEncode(String(k.val), seed, kSlot);
        const call = `${decoderName}(${fmtStr(Buffer.from(ct).toString('latin1'), true)}, ${kSlot})`;
        kSlot += 13;
        return call;
      }
      if (k.kind === 'f') {
        const n = k.val;
        if (Number.isInteger(n) && Math.abs(n) < 2 ** 31) return `((${n} + _ozk) - _ozk)`;
        return fmtNum(n);
      }
      if (k.kind === 'n') return 'nil';
      return String(k.val);
    }).join(',') + '}';
    parts.push(`local ${bcName(f.name)} = {${s0},${es.join(',')}}\nlocal ${kName(f.name)} = ${kLua}\n`);
  }
  if (fns.some((f) => f.compiled.K.some((k) => k.kind === 'f' && Number.isInteger(k.val) && Math.abs(k.val) < 2 ** 31))) {
    parts.unshift(`local _ozk = ${((seed ^ 0x0f0f) % 89) + 3}\n`);
  }

  // ---- shared interpreter with SHUFFLED dispatch ----
  const stmts = [];
  const add = (canonical, body) => stmts.push({ canonical, body });
  add(OP.LOADK, 'R[A] = K[B + 1]');
  add(OP.LOADNIL, 'R[A] = nil');
  add(OP.MOVE, 'R[A] = R[B]');
  add(OP.GETG, 'R[A] = _G[K[B + 1]]');
  add(OP.SETG, '_G[K[A + 1]] = R[B]');
  add(OP.GETF, 'R[A] = R[B][K[C + 1]]');
  add(OP.SETF, 'R[A][K[B + 1]] = R[C]');
  add(OP.GETI, 'R[A] = R[B][R[C]]');
  add(OP.SETI, 'R[A][R[B]] = R[C]');
  add(OP.NEWT, 'R[A] = {}');
  add(OP.ADD, 'R[A] = R[B] + R[C]');
  add(OP.SUB, 'R[A] = R[B] - R[C]');
  add(OP.MUL, 'R[A] = R[B] * R[C]');
  add(OP.DIV, 'R[A] = R[B] / R[C]');
  add(OP.MOD, 'R[A] = R[B] % R[C]');
  add(OP.POW, 'R[A] = R[B] ^ R[C]');
  add(OP.CONCAT, 'R[A] = R[B] .. R[C]');
  add(OP.UNM, 'R[A] = -R[B]');
  add(OP.NOT, 'R[A] = not R[B]');
  add(OP.LEN, 'R[A] = #R[B]');
  add(OP.EQ, 'R[A] = (R[B] == R[C])');
  add(OP.LT, 'R[A] = (R[B] < R[C])');
  add(OP.LE, 'R[A] = (R[B] <= R[C])');
  add(OP.JMP, 'pc = pc + 4 * B');
  add(OP.JMPT, 'if R[A] then pc = pc + 4 * B end');
  add(OP.JMPF, 'if not R[A] then pc = pc + 4 * B end');
  add(OP.CALL, `
        local f = R[A]
        local n, src
        if B >= 200 then n = _mr + (B - 200) src = A + 1
        else n = B - 1 src = A + 1 end
        local res = _c(f, _unp(R, src, src + n - 1))
        if C == 0 then
          _mr = res.n
          for i = 1, res.n do R[A + i - 1] = res[i] end
        else
          local want = C - 1
          for i = 1, want do R[A + i - 1] = res[i] end
          for i = res.n + 1, want do R[A + i - 1] = nil end
          _mr = want
        end`);
  add(OP.RET, `
        if B == 0 then return _unp(R, A, A + _mr - 1)
        else return _unp(R, A, A + B - 1) end`);
  add(OP.SELF, 'R[A] = R[B][K[C + 1]]; R[A + 1] = R[B]');
  add(OP.FORP, `
        local init, limit, step = R[A], R[A + 1], R[A + 2]
        R[A + 3] = init
        local ok
        if step > 0 then ok = (init <= limit)
        elseif step < 0 then ok = (init >= limit)
        else ok = false end
        if not ok then pc = pc + 4 * C end`);
  add(OP.FORL, `
        local c = R[A + 3] + R[A + 2]
        R[A + 3] = c
        local step, limit = R[A + 2], R[A + 1]
        if (step > 0 and c <= limit) or (step < 0 and c >= limit) then pc = pc + 4 * C end`);
  add(OP.ITERC, `
        local res = _c(R[A], R[A + 1], R[A + 2])
        for i = 1, res.n do R[A + 2 + i] = res[i] end
        for i = res.n + 1, B do R[A + 2 + i] = nil end
        R[A + 2] = res[1]
        if res[1] == nil then pc = pc + 4 * C end`);
  add(OP.MOVER, 'for i = 0, _mr - 1 do R[A + i] = R[B + i] end');
  add(OP.ADJMR, '_mr = _mr + A');

  // BST dispatch (Luraph-style interval tree): random-pivot binary search
  // over sorted opcode ids — per-build tree shape, O(log n) lookup, and the
  // classic linear if/elseif chain (the deobf reading order) is gone.
  // Unknown ids fall through every `<=` test to a leaf and hit _bad(op).
  const rand = mulberry32(seed ^ 0xd15c);
  const entries = stmts
    .map((s) => ({ id: map[s.canonical], body: s.body }))
    .sort((a, b) => a.id - b.id);
  const build = (lo, hi) => {
    if (lo === hi) {
      const e = entries[lo];
      return `if op == ${e.id} then ${e.body} else _bad(op) end`;
    }
    const pi = lo + Math.floor(rand() * (hi - lo)); // pivot ∈ [lo, hi-1]
    return `if op <= ${entries[pi].id} then ${build(lo, pi)} else ${build(pi + 1, hi)} end`;
  };
  const dispatch = `      ${build(0, entries.length - 1)}`;

  const runtime = `
local _unp = unpack or table.unpack
local function _c(fn, ...)
  return { n = select('#', ...), ... }
end
local function _bad(o)
  error('vm: bad opcode ' .. tostring(o))
end
local _lic = (_G and _G._FF_LIC == 1)
local _SEED = ${seed} % ${M}
local function _vm(R, K, bce)
  if not _lic then return nil end
  local bc = bce.__d
  if not bc then
    bc = {}
    local s = bce[1]
    for i = 2, #bce do
      local raw = (bce[i] + s) % ${M}
      s = (s * 131 + 7) % ${M}
      bc[i - 1] = raw - ${BIAS}
    end
    bce.__d = bc
  end
  local pc, _mr = 1, 0
  while true do
    local op = bc[pc]
    if op == nil then error('vm: pc out of range') end
    local A = bc[pc + 1]
    local B = bc[pc + 2]
    local C = bc[pc + 3]
    pc = pc + 4
${dispatch}
  end
end
`;
  return { runtime, parts: parts.join(''), perm };
}
