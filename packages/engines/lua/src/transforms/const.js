/**
 * Opaque numeric constants (§3.2: const không được là hằng biểu tượng).
 * n → (n + _oz) - _oz  where _oz is a nonzero seed-derived local.
 * Defeats naive literal extraction / simple constant folding; semantics
 * preserved exactly for |n| < 2^53 (integers stay exact in doubles).
 */

export const OPAQUE_LOCAL = '_oz';

export function opaqueConstants(chunk, seed, skipSet = null) {
  const oz = ((seed ^ 0x51ed) % 97) + 3; // 3..99, never 0
  let count = 0;

  function wrap(n) {
    // AST: (n + _oz) - _oz
    return {
      type: 'Binop', op: '-',
      left: {
        type: 'Binop', op: '+',
        left: { type: 'Number', value: n },
        right: { type: 'Name', name: OPAQUE_LOCAL },
      },
      right: { type: 'Name', name: OPAQUE_LOCAL },
    };
  }

  function walkExpr(e) {
    if (!e) return e;
    switch (e.type) {
      case 'Number':
        if (Number.isInteger(e.value) && Math.abs(e.value) < 2 ** 53) {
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
