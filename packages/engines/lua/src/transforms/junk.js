/**
 * Opaque dead-code injection (junk pass).
 *
 * Injects fake locals, fake functions and fake arithmetic guarded by an
 * ALWAYS-FALSE opaque predicate built from the `_oz` local
 * (PLAN-MAX-HARDEN A3 — seeded mix of families):
 *
 *   parity:  (_oz*_oz + _oz) % 2 == 1   -- oz(oz+1) is even → never true
 *   range:   _oz >= 100 / _oz < 3 / _oz > 99   -- oz ∈ [3,99] (protect.js
 *            decls ct.oz = ((seed ^ 0x51ed) % 97) + 3) → always false
 *   while:   while _oz >= 100 do … end  -- never loops (same range fact)
 *
 * Every variant is FALSE for the declared `_oz` value; when const-mangling
 * runs afterwards the literals become (n+_oz)-_oz which also evaluate to
 * n → still false. A deobfuscator must either prove a number-theory
 * identity (parity) or recover the seed-range of `_oz` (range family).
 *
 * Runs BEFORE strings/const so junk literals also get encrypted/mangled and
 * BEFORE rename so junk locals get fresh names. Skips VM-eligible
 * statement subtrees (their source feeds the VM compiler).
 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FAKE_WORDS = ['k', 'q', 'z', 'w', 'r', 'n', 'm', 'v'];

function mkJunkBody(rand, tag) {
  const n = () => 1 + Math.floor(rand() * 9973);
  const w = FAKE_WORDS[Math.floor(rand() * FAKE_WORDS.length)];
  const j = `_j${w}${tag}`;
  const f = `_f${w}${tag}`;
  const s = `_s${w}${tag}`;
  const stmts = [];

  // fake local + arithmetic chain
  stmts.push({
    type: 'Local', names: [j],
    exprs: [{
      type: 'Binop', op: '+',
      left: { type: 'Number', value: n() },
      right: {
        type: 'Binop', op: '*',
        left: { type: 'Number', value: n() },
        right: { type: 'Number', value: n() },
      },
    }],
  });
  // fake reassignment
  stmts.push({
    type: 'Assign',
    targets: [{ type: 'Name', name: j }],
    exprs: [{
      type: 'Binop', op: '+',
      left: {
        type: 'Binop', op: '%',
        left: { type: 'Name', name: j },
        right: { type: 'Number', value: 97 + Math.floor(rand() * 90) },
      },
      right: { type: 'Number', value: n() },
    }],
  });
  // fake string local (gets encrypted by the strings pass)
  stmts.push({
    type: 'Local', names: [s],
    exprs: [{ type: 'String', value: `ff~${n().toString(36)}~${n().toString(36)}` }],
  });
  // fake function
  stmts.push({
    type: 'LocalFunction', name: f,
    func: {
      type: 'Function',
      params: [{ type: 'Name', name: 'a' }, { type: 'Name', name: 'b' }],
      body: [
        {
          type: 'If',
          clauses: [{
            cond: {
              type: 'Binop', op: '>',
              left: { type: 'Name', name: 'a' },
              right: { type: 'Number', value: n() },
            },
            body: [{
              type: 'Return',
              exprs: [{
                type: 'Binop', op: '+',
                left: { type: 'Name', name: 'b' },
                right: { type: 'Number', value: n() },
              }],
            }],
          }],
          elseBody: null,
        },
        {
          type: 'Return',
          exprs: [{
            type: 'Binop', op: '*',
            left: { type: 'Name', name: 'a' },
            right: { type: 'Number', value: n() },
          }],
        },
      ],
    },
  });
  // fake call (never runs)
  stmts.push({
    type: 'ExprStat',
    expr: {
      type: 'Call',
      fn: { type: 'Name', name: f },
      args: [{ type: 'Number', value: n() }, { type: 'Name', name: j }],
    },
  });
  return stmts;
}

function mkFalseCond(rand) {
  const oz = () => ({ type: 'Name', name: '_oz' });
  const num = (v) => ({ type: 'Number', value: v });
  const bin = (op, l, r) => ({ type: 'Binop', op, left: l, right: r });
  switch (Math.floor(rand() * 4)) {
    case 0:
      // parity: oz(oz+1) is even for EVERY integer oz → == 1 never holds.
      // Folding needs a number-theory identity, not just a value lookup.
      return bin('==',
        bin('%',
          bin('+', bin('*', oz(), oz()), oz()),
          num(2)),
        num(1));
    case 1: return bin('>=', oz(), num(100)); // oz ≤ 99 → false
    case 2: return bin('<', oz(), num(3));    // oz ≥ 3 → false
    default: return bin('>', oz(), num(99));  // oz ≤ 99 → false
  }
}

function mkGuard(body, rand) {
  // Always-false If-guard: junk sits in the THEN branch (never executes).
  return {
    type: 'If',
    clauses: [{ cond: mkFalseCond(rand), body }],
    elseBody: null,
  };
}

function mkGuardWhile(body, rand) {
  // Never-entering While-guard (range family only): same zero-cost dead
  // body, different statement shape for pattern-diversity.
  const oz = () => ({ type: 'Name', name: '_oz' });
  const num = (v) => ({ type: 'Number', value: v });
  const cond = rand() < 0.5
    ? { type: 'Binop', op: '>=', left: oz(), right: num(100) }
    : { type: 'Binop', op: '<', left: oz(), right: num(3) };
  return { type: 'While', cond, body };
}

/** collect every statement-list array in the AST (skipping VM subtrees) */
function collectBodies(chunk, skipSet, out) {
  const walkStmts = (stmts) => {
    out.push(stmts);
    for (const s of stmts) {
      if (skipSet && skipSet.has(s)) continue; // VM-eligible subtree — untouched
      switch (s.type) {
        case 'Do': walkStmts(s.body); break;
        case 'While': walkStmts(s.body); break;
        case 'Repeat': walkStmts(s.body); break;
        case 'NumFor': walkStmts(s.body); break;
        case 'GenFor': walkStmts(s.body); break;
        case 'If':
          s.clauses.forEach((c) => walkStmts(c.body));
          if (s.elseBody) walkStmts(s.elseBody);
          break;
        case 'FunctionStat': walkStmts(s.func.body); break;
        case 'LocalFunction': walkStmts(s.func.body); break;
        case 'Local':
        case 'Assign':
        case 'Compound':
        case 'ExprStat':
        case 'Return':
        case 'Break':
        case 'Continue':
          // expressions may contain Function literals
          walkExprs(s);
          break;
        default: break;
      }
    }
  };
  const walkExprs = (s) => {
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (node.type === 'Function') { walkStmts(node.body); return; }
      for (const k of Object.keys(node)) { if (k !== 'type') visit(node[k]); }
    };
    for (const k of Object.keys(s)) { if (k !== 'type' && k !== 'func' && k !== 'path') visit(s[k]); }
  };
  walkStmts(chunk.body);
}

/**
 * @param {object} chunk parsed chunk (mutated in place)
 * @param {number} seed
 * @param {Set} [skipSet] VM-eligible statement nodes
 * @returns {{count:number, guards:number}}
 */
export function injectJunk(chunk, seed, skipSet = null) {
  const rand = mulberry32((seed ^ 0x3a117) >>> 0);
  const bodies = [];
  collectBodies(chunk, skipSet, bodies);

  let count = 0;
  let guards = 0;
  let tag = 0;
  for (const body of bodies) {
    if (body.length < 4) continue;
    // ≥4 statements → ≥1 guard; 1 per ~6 statements, max2 per body
    const k = Math.min(2, Math.floor(body.length / 6) || 1);
    for (let i = 0; i < k; i++) {
      // never insert at/after a top-level `return` — Lua requires return
      // to be the last statement of its block
      let limit = body.findIndex((s) => s.type === 'Return');
      if (limit === -1) limit = body.length;
      const idx = Math.floor(rand() * (limit + 1));
      const junk = mkJunkBody(rand, ++tag);
      body.splice(idx, 0, rand() < 0.3 ? mkGuardWhile(junk, rand) : mkGuard(junk, rand));
      count++;
      guards++;
    }
  }
  return { count, guards };
}
