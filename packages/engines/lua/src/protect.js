/**
 * FoxForge Lua/LuaU protect pipeline.
 *
 * Order (correctness-driven):
 *  1. parse
 *  2. VM eligibility: top-level functions with NO upvalue capture (chunk
 *     locals declared before them) and no nested closures/vararg
 *  2.5 junk: opaque dead-code guards (standard+max; skips VM subtrees)
 *  3. strings + opaque constants on everything EXCEPT VM-eligible bodies
 *     (their literals go through the VM K-pool path instead)
 *  4. rename locals (whole AST, incl. VM bodies — compile after rename)
 *  4.5 control-flow flattening (standard+max) — post-rename (unique names
 *     make hoisting rebinding-impossible; `_st`/`_s` can't collide)
 *  5. extract VM-eligible functions → compile → encode → text sections
 *  6. envelope (watermark + integrity + limbo decoy) around remaining body
 *  7. assemble: decoder → K tables → runtime → wrappers → envelope → body
 *  8. max-only payload wrap: the ENTIRE assembled program becomes an
 *     xor+base64 blob decoded+hash-verified+loaded only behind the outer
 *     `_FF_LIC == 1` gate (Luraph LPH$-style) — raw output exposes zero
 *     structure, and any payload tamper falls deterministically into limbo.
 */
import { parse } from './parser.js';
import { printChunk } from './printer.js';
import { renameLocals } from './transforms/rename.js';
import { encryptStrings, decoderSource, xorEncode, keyByte } from './transforms/strings.js';
import { opaqueConstants, OPAQUE_LOCAL } from './transforms/const.js';
import { envelope } from './transforms/envelope.js';
import { injectJunk } from './transforms/junk.js';
import { cffPass } from './transforms/cff.js';
import { compileFunction, canVmCompile, VmUnsupported } from './vm/compile.js';
import { emitChunk } from './vm/emit.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── scope analysis: does fn reference prior chunk locals (upvalues)? ── */
function hasUpvalueCapture(fn, priorLocals) {
  const stack = [new Set()];
  let captured = false;
  const isLocal = (n) => stack.some((s) => s.has(n));
  const ref = (n) => { if (!isLocal(n) && priorLocals.has(n)) captured = true; };
  const walkExpr = (e) => {
    if (!e || captured) return;
    switch (e.type) {
      case 'Name': ref(e.name); break;
      case 'Index': walkExpr(e.obj); walkExpr(e.key); break;
      case 'Call': walkExpr(e.fn); e.args.forEach(walkExpr); break;
      case 'MethodCall': walkExpr(e.obj); e.args.forEach(walkExpr); break;
      case 'Function': captured = true; return; // nested closure → handled by canVmCompile anyway
      case 'Table': e.array.forEach(walkExpr); e.hash.forEach((h) => { walkExpr(h.key); walkExpr(h.value); }); break;
      case 'Binop': walkExpr(e.left); walkExpr(e.right); break;
      case 'Unop': walkExpr(e.operand); break;
      case 'Paren': walkExpr(e.expr); break;
      default: break;
    }
  };
  const walkStat = (s) => {
    if (captured) return;
    switch (s.type) {
      case 'Local': s.exprs.forEach(walkExpr); s.names.forEach((n) => stack[stack.length - 1].add(n)); break;
      case 'Assign': s.exprs.forEach(walkExpr); s.targets.forEach((t) => {
        if (t.type === 'Name') {
          if (isLocal(t.name)) { /* own local write ok */ }
          else if (priorLocals.has(t.name)) captured = true;
        } else walkExpr(t);
      }); break;
      case 'Compound': walkExpr(s.value); walkExpr(s.target); break;
      case 'ExprStat': walkExpr(s.expr); break;
      case 'Do': stack.push(new Set()); s.body.forEach(walkStat); stack.pop(); break;
      case 'While': walkExpr(s.cond); stack.push(new Set()); s.body.forEach(walkStat); stack.pop(); break;
      case 'Repeat': stack.push(new Set()); s.body.forEach(walkStat); walkExpr(s.cond); stack.pop(); break;
      case 'NumFor': walkExpr(s.start); walkExpr(s.stop); if (s.step) walkExpr(s.step); stack.push(new Set([s.var])); s.body.forEach(walkStat); stack.pop(); break;
      case 'GenFor': s.exprs.forEach(walkExpr); stack.push(new Set(s.names)); s.body.forEach(walkStat); stack.pop(); break;
      case 'If': s.clauses.forEach((c) => { walkExpr(c.cond); stack.push(new Set()); c.body.forEach(walkStat); stack.pop(); }); if (s.elseBody) { stack.push(new Set()); s.elseBody.forEach(walkStat); stack.pop(); } break;
      case 'Return': s.exprs.forEach(walkExpr); break;
      case 'FunctionStat': case 'LocalFunction': captured = true; return;
      case 'Break': case 'Continue': break;
      default: captured = true;
    }
  };
  // params own scope
  stack[0] = new Set(fn.params.filter((p) => p.type === 'Name').map((p) => p.name));
  fn.body.forEach(walkStat);
  return captured;
}

/** collect chunk-level local names declared at statement level */
function chunkLocalsOf(body) {
  const names = new Set();
  for (const s of body) {
    if (s.type === 'Local') s.names.forEach((n) => names.add(n));
    else if (s.type === 'LocalFunction') names.add(s.name);
    else if (s.type === 'NumFor') names.add(s.var);
    else if (s.type === 'GenFor') s.names.forEach((n) => names.add(n));
  }
  return names;
}

/**
 * @param {string} src lua source
 * @param {{seed:number, buildId?:string, profile?:'lite'|'standard'|'max'}} opts
 * @returns {{code: string, stats: object}}
 */
export function protect(src, opts = {}) {
  const seed = (opts.seed ?? 0x9e3779b9) & 0x3fffffff;
  const buildId = opts.buildId || `b${seed.toString(36)}`;
  const profile = opts.profile || 'standard';
  const t0 = Date.now();

  const ast = parse(src);

  /* 2. VM eligibility (top-level functions only; nodes STAY in body so
        rename sees their params/paths — removed only after compile) */
  const prior = new Set();
  const vmTargets = [];
  const vmSet = new Set();
  let vmSkipped = 0;
  for (const s of ast.body) {
    let fn = null, kind = null;
    if (s.type === 'LocalFunction') { fn = s.func; kind = 'local'; }
    else if (s.type === 'FunctionStat') { fn = s.func; kind = s.isMethod ? 'method' : 'stat'; }
    if (!fn) {
      if (s.type === 'Local') s.names.forEach((n) => prior.add(n));
      else if (s.type === 'LocalFunction') prior.add(s.name);
      else if (s.type === 'NumFor') prior.add(s.var);
      else if (s.type === 'GenFor') s.names.forEach((n) => prior.add(n));
      continue;
    }
    // self-name counts as prior (recursive local function → capture → fallback)
    const selfSet = new Set(prior);
    if (kind === 'local') selfSet.add(s.name);
    const eligible = profile === 'max' && canVmCompile(fn) && !hasUpvalueCapture(fn, selfSet);
    if (eligible) {
      vmTargets.push({ node: s, kind, fn });
      vmSet.add(s);
      if (kind === 'local') prior.add(s.name);
      // stat/method: path head locals already tracked via prior (Local above)
    } else {
      vmSkipped++;
      if (kind === 'local') prior.add(s.name);
    }
  }

  /* decoder global name (per-build, anti-fingerprint) */
  const rand = mulberry32(seed ^ 0xa5a5);
  const hex = Math.floor(rand() * 0xfffff).toString(36);
  const decoderName = `_s${hex}`;

  /* 2.5 junk: opaque dead code (standard+max) — before strings/const so its
        literals get encrypted/mangled too; skips VM-eligible subtrees */
  let junkStats = { count: 0, guards: 0 };
  if (profile !== 'lite') junkStats = injectJunk(ast, seed, vmSet);

  /* 3a. strings — SKIP VM-eligible bodies (literals go via K pool) */
  const st = encryptStrings(ast, seed, decoderName, vmSet);

  /* 3c. opaque constants (incl. junk numbers) */
  const ct = opaqueConstants(ast, seed, vmSet);

  /* 4. rename locals (whole AST, incl. VM bodies — compile after rename) */
  renameLocals(ast, seed);

  /* 4.5. control-flow flattening (standard+max) — AFTER rename: every
     local has a unique fresh name, so hoisting can never rebind a
     reference; `_st`/`_s` cannot collide with rename's naming styles or
     the `_s<hex>` decoder. AFTER const: state ids come out mangled. */
  let cffStats = { flattened: 0, skipped: 0, segments: 0 };
  if (profile !== 'lite') {
    const vmBodies = new Set(vmTargets.map((t) => t.fn.body));
    cffStats = cffPass(ast, seed, vmBodies);
  }

  /* 5. compile VM targets (post-rename names) */
  const compiled = [];
  let vmInstr = 0;
  for (const t of vmTargets) {
    try {
      const params = t.fn.params.map((p) => p.name);
      const c = compileFunction(t.fn, params);
      vmInstr += c.code.length;
      compiled.push({ ...t, params, compiled: c });
    } catch (e) {
      if (e instanceof VmUnsupported) {
        vmSet.delete(t.node); // stay plaintext
        vmSkipped++;
      } else throw e;
    }
  }
  // replace compiled VM nodes with wrapper AST at their ORIGINAL position
  // (keeps local scope visibility + envelope ordering intact)
  {
    const byNode = new Map(compiled.map((t, i) => [t.node, { t, i }]));
    ast.body = ast.body.map((s) => {
      const hit = byNode.get(s);
      if (!hit) return s;
      const { t, i } = hit;
      const params = t.fn.params; // post-rename Name nodes
      const call = {
        type: 'Call',
        fn: { type: 'Name', name: '_vm' },
        args: [
          { type: 'Table', array: t.params.map((n) => ({ type: 'Name', name: n })), hash: [] },
          { type: 'Name', name: `__ff${i}__K` },
          { type: 'Name', name: `__ff${i}__B` },
        ],
      };
      const func = { params, body: [{ type: 'Return', exprs: [call] }] };
      if (t.kind === 'local') return { type: 'LocalFunction', name: t.node.name, func, line: t.node.line };
      return { type: 'FunctionStat', path: t.node.path, isMethod: t.node.isMethod, func, line: t.node.line };
    });
  }

  /* 6. envelope around remaining body */
  let envPreamble = [], envWrap = null;
  if (st.count > 0) {
    const env = envelope(ast, { seed, stringCount: st.count, buildId, decoderName });
    envPreamble = env.preamble;
    envWrap = env.wrap;
  }

  /* 7. assemble text sections */
  const sections = [];
  // decoder needed when plaintext strings exist OR any VM K-pool strings
  if (st.count > 0 || compiled.length > 0) sections.push(decoderSource(seed, decoderName));

  // K tables + bc (encoded), for VM functions
  if (compiled.length) {
    const { runtime, parts } = emitChunk(compiled.map((t, i) => ({
      name: `__ff${i}`,
      compiled: t.compiled,
      salt: i * 7919 + 13,
    })), { seed, decoderName });
    sections.push(parts);
    sections.push(runtime);
  }

  /* AST part printed: _oz decl + envelope preamble + wrap/body */
  let astSection = '';
  {
    const bodyNodes = [];
    // `_oz` is needed by const-wrapped literals AND by junk guards (parity +
    // range families). A source with ≥4 statements but ZERO integer
    // literals used to skip this decl while junk still injected `_oz`
    // guards → nil arithmetic at runtime. Decl whenever either consumer ran.
    if (ct.count > 0 || (junkStats && junkStats.guards > 0)) {
      bodyNodes.push({ type: 'Local', names: [OPAQUE_LOCAL], exprs: [{ type: 'Number', value: ct.oz }] });
    }
    if (envWrap) {
      bodyNodes.push(...envPreamble, envWrap);
    } else {
      bodyNodes.push(...ast.body);
    }
    astSection = printChunk({ type: 'Chunk', body: bodyNodes });
  }

  let code = sections.join('\n') + '\n' + astSection;

  /* 8. max-only outer payload wrap (Luraph LPH$-style).
     Everything above — decoder, K tables, VM runtime, envelope, body —
     is xor+base64'd into one blob. The wrapper decodes it ONLY when
     `_G._FF_LIC == 1`, re-hashes it (integrity → deterministic limbo on
     any tamper) and runs it via `(loadstring or load)` (fengari/Luau/5.1
     compatible). standard/lite stay printable: their equivalence tests run
     WITHOUT a license. Slot region [500000,599990] is disjoint from string
     slots (<900000), the envelope (900000+) and the VM K-pool (≥2000000). */
  if (profile === 'max') {
    const whex = Math.floor(rand() * 0xfffff).toString(36);
    const wDec = `_p${whex}`;   // wrapper decoder fn
    const wB64 = `_y${whex}`;   // base64 decoder fn
    const wBlob = `_w${whex}`;  // blob local
    const wSrc = `_q${whex}`;   // decoded source local
    const wFn = `_f${whex}`;    // loaded chunk local
    const wHash = `_h${whex}`;  // integrity hash fn
    const slot = 500000 + (seed % 99991);
    const blob = xorEncode(code, seed, slot).toString('base64');
    // integrity hash over UTF-8 bytes — must equal the Lua loop exactly;
    // h*31 < 2^25*31 < 2^31 keeps fengari's int path exact (no imul wrap)
    let expected = 5381;
    for (const b of Buffer.from(code, 'utf8')) expected = (expected * 31 + b) % 33554432;
    code = [
      'if _G and _G._FF_LIC == 1 then',
      decoderSource(seed, wDec),
      `local function ${wB64}(s)`,
      '  local t, v, b = {}, 0, 0',
      '  for i = 1, #s do',
      '    local c = s:byte(i)',
      '    local d',
      '    if c >= 65 and c <= 90 then d = c - 65',
      '    elseif c >= 97 and c <= 122 then d = c - 71',
      '    elseif c >= 48 and c <= 57 then d = c + 4',
      '    elseif c == 43 then d = 62',
      '    elseif c == 47 then d = 63',
      '    else d = -1 end',
      '    if d >= 0 then',
      '      v = v * 64 + d',
      '      b = b + 6',
      '      if b >= 8 then',
      '        b = b - 8',
      '        t[#t + 1] = string.char(math.floor(v / 2 ^ b) % 256)',
      '        v = v % 2 ^ b',
      '      end',
      '    end',
      '  end',
      '  return table.concat(t)',
      'end',
      `local ${wBlob} = "${blob}"`,
      `local ${wSrc} = ${wDec}(${wB64}(${wBlob}), ${slot})`,
      `local function ${wHash}(s)`,
      '  local h = 5381',
      '  for i = 1, #s do h = (h * 31 + s:byte(i)) % 33554432 end',
      '  return h',
      'end',
      `if ${wHash}(${wSrc}) == ${expected} then`,
      `  local ${wFn} = (loadstring or load)(${wSrc})`,
      `  if ${wFn} then ${wFn}() end`,
      'end',
      'end',
    ].join('\n') + '\n';
  }

  return {
    code,
    stats: {
      strings: st.count,
      consts: ct.count,
      vmFunctions: compiled.length,
      vmSkipped,
      vmInstructions: vmInstr,
      junk: junkStats.count,
      cff: cffStats.flattened,
      cffSkipped: cffStats.skipped,
      cffSegments: cffStats.segments,
      renamed: true,
      ms: Date.now() - t0,
      buildId,
      profile,
    },
  };
}
