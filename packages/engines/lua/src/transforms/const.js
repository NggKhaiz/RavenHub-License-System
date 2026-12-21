/**
 * Opaque numeric constants (§3.2: const không được là hằng biểu tượng).
 *
 * PLAN-MAX-HARDEN A1 — 5-shape seeded mutation (thay vì1 shape):
 *   1. (n + _oz) - _oz
 *   2. (n - _oz) + _oz
 *   3. _oz + (n - _oz)
 *   4. _oz - (_oz - n)
 *   5. ((n + _oz) - _oz + _oz) - _oz        (double wrap)
 * Chỉ add/sub — MỘT shape `/` sẽ ra float (5.0) trên Lua 5.3 → tostring()
 * đổi → fail equivalence; add/sub giữ integer-type-exact trên mọi target.
 * Intermediates an toàn cho |n| ≤ 2^53-128 (oz ∈ [3,99] — cùng seed
 * formula với protect.js decl) → giá trị double-exact.
 *
 * A2 — hex representation mutation (Prometheus-style): inner literal dương
 * ≤ 0xFFFFFF (seeded ~30%) được đánh dấu `_hex` → printer in `0x…`.
 * Hex literal là INTEGER trên5.1/5.3/LuaJIT/Luau → type+value y nguyên.
 *
 * Defeats naive literal extraction / simple constant folding; semantics
 * preserved exactly for |n| ≤ 2^53-128 (integers stay exact in doubles).
 */

export const OPAQUE_LOCAL = '_oz';

const SHAPE_COUNT = 5;
const HEX_CHANCE = 0.3;
const HEX_MAX = 0xffffff;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function opaqueConstants(chunk, seed, skipSet = null) {
  const oz = ((seed ^ 0x51ed) % 97) + 3; // 3..99, never 0
  const rand = mulberry32((seed ^ 0x51c0de) >>> 0);
  let count = 0;

  const ozName = () => ({ type: 'Name', name: OPAQUE_LOCAL });
  const add = (l, r) => ({ type: 'Binop', op: '+', left: l, right: r });
  const sub = (l, r) => ({ type: 'Binop', op: '-', left: l, right: r });

  function wrap(n) {
    const num = { type: 'Number', value: n };
    // A2: hex representation (positive integers only — `-0x5` would parse
    // as unary-minus and change the AST shape; decimals stay type-exact too)
    if (Number.isInteger(n) && n > 0 && n <= HEX_MAX && rand() < HEX_CHANCE) {
      num._hex = true;
    }
    switch (Math.floor(rand() * SHAPE_COUNT)) {
      case 0: return sub(add(num, ozName()), ozName());
      case 1: return add(sub(num, ozName()), ozName());
      case 2: return add(ozName(), sub(num, ozName()));
      case 3: return sub(ozName(), sub(ozName(), num));
      default: {
        const inner = sub(add(num, ozName()), ozName());
        return sub(add(inner, ozName()), ozName());
      }
    }
  }

  function walkExpr(e) {
    if (!e) return e;
    switch (e.type) {
      case 'Number':
        if (Number.isInteger(e.value) && Math.abs(e.value) <= Number.MAX_SAFE_INTEGER - 128) {
          count++;
          return wrap(e.value);
        }
        return e;
      case 'Paren': e.expr = walkExpr(e.expr); return e;
      case 'Index': e.obj = walkExpr(e.obj); e.key = walkExpr(e.key); return e;
      case 'Call': e.fn = walkExpr(e.fn); e.args = e.args.map(walkExpr); return e;
      case 'MethodCall': e.obj = walkExpr(e.obj); e.args = e.args.map(walkExpr); return e;
      case 'Function': e.body.forEach(walkStat); return e;
      case 'Table':
        e.array = e.array.map(walkExpr);
        e.hash = e.hash.map((h) => ({ key: h.key, value: walkExpr(h.value) }));
        return e;
      case 'Binop': e.left = walkExpr(e.left); e.right = walkExpr(e.right); return e;
      case 'Unop': e.operand = walkExpr(e.operand); return e;
      default: return e; // Name/Nil/True/False/String/Vararg
    }
  }

  function walkStat(s) {
    switch (s.type) {
      case 'Local': s.exprs = s.exprs.map(walkExpr); break;
      case 'Assign': s.exprs = s.exprs.map(walkExpr); s.targets = s.targets.map(walkExpr); break;
      case 'Compound': s.value = walkExpr(s.value); s.target = walkExpr(s.target); break;
      case 'ExprStat': s.expr = walkExpr(s.expr); break;
      case 'Do': s.body.forEach(walkStat); break;
      case 'While': s.cond = walkExpr(s.cond); s.body.forEach(walkStat); break;
      case 'Repeat': s.body.forEach(walkStat); s.cond = walkExpr(s.cond); break;
      case 'NumFor':
        // loop bounds stay raw Numbers (kept simple + exact); body transformed
        s.body.forEach(walkStat); break;
      case 'GenFor': s.exprs = s.exprs.map(walkExpr); s.body.forEach(walkStat); break;
      case 'If': s.clauses.forEach((cl) => { cl.cond = walkExpr(cl.cond); cl.body.forEach(walkStat); }); if (s.elseBody) s.elseBody.forEach(walkStat); break;
      case 'FunctionStat': if (!skipSet || !skipSet.has(s)) s.func.body.forEach(walkStat); break;
      case 'LocalFunction': if (!skipSet || !skipSet.has(s)) s.func.body.forEach(walkStat); break;
      case 'Return': s.exprs = s.exprs.map(walkExpr); break;
      default: break;
    }
  }

  chunk.body.forEach(walkStat);
  return { chunk, count, oz };
}
