/**
 * FoxForge Lua VM compiler — AST → register ISA.
 *
 * Supported: locals/assign/compound, calls/methods (incl. multret), return,
 * break/continue, if/elseif/else, while, repeat, numeric-for, generic-for
 * (pairs protocol), tables, index, binop/unop, and/or short-circuit.
 * NOT supported (function falls back to plaintext+transforms): nested
 * functions/closures, vararg, function statements inside the body.
 *
 * CALL A B C: base=A; B = nargs+1 (255 = dynamic nargs from _mr);
 * C = nresults+1 (0 = multret → results at A.., count in _mr).
 * RET A 0 → return R[A..A+_mr-1]; RET A B → return R[A..A+B-1].
 */

export const OP = {
  LOADK: 0, LOADNIL: 1, MOVE: 2, GETG: 3, SETG: 4,
  GETF: 5, SETF: 6, GETI: 7, SETI: 8, NEWT: 9,
  ADD: 10, SUB: 11, MUL: 12, DIV: 13, MOD: 14, POW: 15,
  CONCAT: 16, UNM: 17, NOT: 18, LEN: 19,
  EQ: 20, LT: 21, LE: 22,
  JMP: 23, JMPT: 24, JMPF: 25,
  CALL: 26, RET: 27, SELF: 28,
  FORP: 29, FORL: 30, ITERC: 31,
  MOVER: 32, ADJMR: 33,
};
export const OP_COUNT = 34;

export class VmUnsupported extends Error {
  constructor(what) { super(`vm-unsupported: ${what}`); this.what = what; }
}

export function canVmCompile(fn) {
  let ok = true;
  const walkExpr = (e) => {
    if (!ok || !e) return;
    switch (e.type) {
      case 'Function': case 'Vararg': ok = false; return;
      case 'Call': walkExpr(e.fn); e.args.forEach(walkExpr); break;
      case 'MethodCall': walkExpr(e.obj); e.args.forEach(walkExpr); break;
      case 'Index': walkExpr(e.obj); walkExpr(e.key); break;
      case 'Binop': walkExpr(e.left); walkExpr(e.right); break;
      case 'Unop': walkExpr(e.operand); break;
      case 'Paren': walkExpr(e.expr); break;
      case 'Table': e.array.forEach(walkExpr); e.hash.forEach((h) => { walkExpr(h.key); walkExpr(h.value); }); break;
      default: break;
    }
  };
  const walkStat = (s) => {
    if (!ok) return;
    switch (s.type) {
      case 'Local': s.exprs.forEach(walkExpr); break;
      case 'Assign': s.exprs.forEach(walkExpr); s.targets.forEach(walkExpr); break;
      case 'Compound': walkExpr(s.value); walkExpr(s.target); break;
      case 'ExprStat': walkExpr(s.expr); break;
      case 'Do': s.body.forEach(walkStat); break;
      case 'While': walkExpr(s.cond); s.body.forEach(walkStat); break;
      case 'Repeat': s.body.forEach(walkStat); walkExpr(s.cond); break;
      case 'NumFor': walkExpr(s.start); walkExpr(s.stop); if (s.step) walkExpr(s.step); s.body.forEach(walkStat); break;
      case 'GenFor': s.exprs.forEach(walkExpr); s.body.forEach(walkStat); break;
      case 'If': s.clauses.forEach((c) => { walkExpr(c.cond); c.body.forEach(walkStat); }); if (s.elseBody) s.elseBody.forEach(walkStat); break;
      case 'FunctionStat': case 'LocalFunction': ok = false; return;
      case 'Return': s.exprs.forEach(walkExpr); break;
      case 'Break': case 'Continue': break;
      default: ok = false;
    }
  };
  fn.body.forEach(walkStat);
  return ok;
}

export function compileFunction(fn, paramNames) {
  const code = [];
  const K = [];
  const kIndex = new Map();
  const addK = (val, kind) => {
    const key = kind + ' ' + String(val);
    if (kIndex.has(key)) return kIndex.get(key);
    K.push({ kind, val });
    kIndex.set(key, K.length - 1);
    return K.length - 1;
  };

  let nextReg = 1;
  const freeStack = [];
  const scopes = [new Map()];
  const loopStack = [];

  const pushScope = () => scopes.push(new Map());
  const popScope = () => {
    const m = scopes.pop();
    for (const reg of m.values()) freeStack.push(reg);
  };
  const declare = (name) => {
    const reg = freeStack.length ? freeStack.pop() : nextReg++;
    if (nextReg > 240) throw new VmUnsupported('too many registers');
    scopes[scopes.length - 1].set(name, reg);
    return reg;
  };
  const lookup = (name) => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const r = scopes[i].get(name);
      if (r !== undefined) return r;
    }
    return null;
  };
  const isLocalReg = (r) => {
    for (const m of scopes) for (const v of m.values()) if (v === r) return true;
    return false;
  };

  const emit = (op, A = 0, B = 0, C = 0) => { code.push([op, A, B, C]); return code.length - 1; };
  const jumpHere = (at) => { code[at][2] = code.length - (at + 1); };
  const jumpTo = (at, target) => { code[at][2] = target - (at + 1); };

  const allocTemp = () => {
    const r = freeStack.length ? freeStack.pop() : nextReg++;
    if (nextReg > 240) throw new VmUnsupported('too many registers');
    return r;
  };
  const freeTemp = (r) => { if (!isLocalReg(r)) freeStack.push(r); };
  const allocConsecutive = (n) => {
    const r = nextReg;
    nextReg += n;
    if (nextReg > 240) throw new VmUnsupported('too many registers');
    return r;
  };
  const freeConsecutive = (base, n) => {
    for (let i = n - 1; i >= 0; i--) {
      const r = base + i;
      if (r === nextReg - 1) { nextReg--; continue; }
      if (!isLocalReg(r)) freeStack.push(r);
    }
  };

  function compileExpr(e, wantMultret = false) {
    switch (e.type) {
      case 'Nil': { const r = allocTemp(); emit(OP.LOADK, r, addK(null, 'n')); return r; }
      case 'True': { const r = allocTemp(); emit(OP.LOADK, r, addK(true, 'b')); return r; }
      case 'False': { const r = allocTemp(); emit(OP.LOADK, r, addK(false, 'b')); return r; }
      case 'Number': { const r = allocTemp(); emit(OP.LOADK, r, addK(e.value, 'f')); return r; }
      case 'String': { const r = allocTemp(); emit(OP.LOADK, r, addK(e.value, 's')); return r; }
      case 'Name': {
        const reg = lookup(e.name);
        if (reg !== null) return reg;
        const r = allocTemp();
        emit(OP.GETG, r, addK(e.name, 's'));
        return r;
      }
      case 'Paren': return compileExpr(e.expr, wantMultret);
      case 'Index': {
        const obj = compileExpr(e.obj);
        let r;
        if (e.key.type === 'String' || e.key.type === 'Number') {
          r = allocTemp();
          emit(OP.GETF, r, obj, addK(e.key.value, e.key.type === 'String' ? 's' : 'f'));
        } else {
          const key = compileExpr(e.key);
          r = allocTemp();
          emit(OP.GETI, r, obj, key);
          freeTemp(key);
        }
        freeTemp(obj);
        return r;
      }
      case 'Binop': {
        if (e.op === 'and' || e.op === 'or') {
          const l = compileExpr(e.left);
          const out = allocTemp();
          emit(OP.MOVE, out, l);
          freeTemp(l);
          const j = emit(e.op === 'and' ? OP.JMPF : OP.JMPT, out, 0);
          const r = compileExpr(e.right);
          emit(OP.MOVE, out, r);
          freeTemp(r);
          jumpHere(j);
          return out;
        }
        const l = compileExpr(e.left);
        const r = compileExpr(e.right);
        const out = allocTemp();
        const bin = { '+': OP.ADD, '-': OP.SUB, '*': OP.MUL, '/': OP.DIV, '%': OP.MOD, '^': OP.POW, '..': OP.CONCAT, '==': OP.EQ, '<': OP.LT, '<=': OP.LE, '~=': OP.EQ, '>': OP.LT, '>=': OP.LE };
        if (!(e.op in bin)) throw new VmUnsupported(`binop ${e.op}`);
        if (e.op === '>' || e.op === '>=') emit(bin[e.op], out, r, l);
        else emit(bin[e.op], out, l, r);
        if (e.op === '~=') emit(OP.NOT, out, out);
        freeTemp(l); freeTemp(r);
        return out;
      }
      case 'Unop': {
        const v = compileExpr(e.operand);
        const out = allocTemp();
        if (e.op === '-') emit(OP.UNM, out, v);
        else if (e.op === 'not') emit(OP.NOT, out, v);
        else if (e.op === '#') emit(OP.LEN, out, v);
        else throw new VmUnsupported(`unop ${e.op}`);
        freeTemp(v);
        return out;
      }
      case 'Table': {
        const r = allocTemp();
        emit(OP.NEWT, r, e.array.length, e.hash.length);
        e.array.forEach((v, i) => {
          const vr = compileExpr(v);
          const kr = allocTemp();
          emit(OP.LOADK, kr, addK(i + 1, 'f'));
          emit(OP.SETI, r, kr, vr);
          freeTemp(kr); freeTemp(vr);
        });
        for (const h of e.hash) {
          const vr = compileExpr(h.value);
          if (h.key.type === 'String') emit(OP.SETF, r, addK(h.key.value, 's'), vr);
          else {
            const kr = compileExpr(h.key);
            emit(OP.SETI, r, kr, vr);
            freeTemp(kr);
          }
          freeTemp(vr);
        }
        return r;
      }
      case 'Call': return compileCall(e, wantMultret);
      case 'MethodCall': return compileMethodCall(e, wantMultret);
      default: throw new VmUnsupported(`expr ${e.type}`);
    }
  }

  function compileCall(e, wantMultret) {
    const nargs = e.args.length;
    const frame = allocConsecutive(1 + nargs);
    const fnReg = compileExpr(e.fn);
    if (fnReg !== frame) { emit(OP.MOVE, frame, fnReg); freeTemp(fnReg); }
    const lastMulti = nargs > 0 && (e.args[nargs - 1].type === 'Call' || e.args[nargs - 1].type === 'MethodCall');
    e.args.forEach((a, i) => {
      const isLastMulti = lastMulti && i === nargs - 1;
      const ar = compileExpr(a, isLastMulti);
      const target = frame + 1 + i;
      if (isLastMulti) {
        emit(OP.MOVER, target, ar, 0); // move _mr results into place
        freeTemp(ar);
      } else if (ar !== target) { emit(OP.MOVE, target, ar); freeTemp(ar); }
    });
    const B = lastMulti ? 200 + (nargs - 1) : nargs + 1;
    emit(OP.CALL, frame, B, wantMultret ? 0 : 2);
    if (!wantMultret) freeConsecutive(frame + 1, nargs);
    return frame;
  }

  function compileMethodCall(e, wantMultret) {
    const nargs = e.args.length;
    const frame = allocConsecutive(2 + nargs);
    const obj = compileExpr(e.obj);
    emit(OP.SELF, frame, obj, addK(e.name, 's'));
    freeTemp(obj);
    const lastMulti = nargs > 0 && (e.args[nargs - 1].type === 'Call' || e.args[nargs - 1].type === 'MethodCall');
    e.args.forEach((a, i) => {
      const isLastMulti = lastMulti && i === nargs - 1;
      const ar = compileExpr(a, isLastMulti);
      const target = frame + 2 + i;
      if (isLastMulti) {
        emit(OP.MOVER, target, ar, 0);
        freeTemp(ar);
      } else if (ar !== target) { emit(OP.MOVE, target, ar); freeTemp(ar); }
    });
    const B = lastMulti ? 200 + nargs : nargs + 2;
    emit(OP.CALL, frame, B, wantMultret ? 0 : 2);
    if (!wantMultret) freeConsecutive(frame + 2, nargs);
    return frame;
  }

  function compileStat(s) {
    switch (s.type) {
      case 'Local': {
        const parts = [];
        s.exprs.forEach((e, i) => {
          const isLast = i === s.exprs.length - 1;
          const multi = isLast && (e.type === 'Call' || e.type === 'MethodCall');
          parts.push({ r: compileExpr(e, multi), multi });
        });
        let consumedByMulti = false;
        parts.forEach((p, i) => {
          if (p.multi && !consumedByMulti) {
            const want = s.names.length - i;
            for (let j = 0; j < want; j++) {
              const nr = declare(s.names[i + j]);
              if (p.r + j !== nr) emit(OP.MOVE, nr, p.r + j);
            }
            freeConsecutive(p.r, want);
            consumedByMulti = true;
          } else if (!consumedByMulti) {
            const nr = declare(s.names[i]);
            if (p.r !== nr) { emit(OP.MOVE, nr, p.r); freeTemp(p.r); }
          }
        });
        for (let i = parts.length; i < s.names.length; i++) {
          emit(OP.LOADNIL, declare(s.names[i]), 0);
        }
        break;
      }
      case 'Assign': {
        const vals = [];
        let multiBase = -1, multiWant = 0;
        s.exprs.forEach((e, i) => {
          const isLast = i === s.exprs.length - 1;
          const multi = isLast && (e.type === 'Call' || e.type === 'MethodCall') && s.targets.length > i;
          if (multi) {
            multiBase = compileExpr(e, true);
            multiWant = s.targets.length - i;
            for (let j = 0; j < multiWant; j++) vals.push(multiBase + j);
          } else vals.push(compileExpr(e));
        });
        while (vals.length < s.targets.length) vals.push(-1);
        const nilRegs = [];
        s.targets.forEach((t, i) => {
          let v = vals[i];
          if (v < 0) { v = allocTemp(); emit(OP.LOADNIL, v, 0); nilRegs.push(v); }
          if (t.type === 'Name') {
            const reg = lookup(t.name);
            if (reg !== null) { if (v !== reg) emit(OP.MOVE, reg, v); }
            else emit(OP.SETG, addK(t.name, 's'), v);
          } else if (t.type === 'Index') {
            const obj = compileExpr(t.obj);
            if (t.key.type === 'String' || t.key.type === 'Number') {
              emit(OP.SETF, obj, addK(t.key.value, t.key.type === 'String' ? 's' : 'f'), v);
            } else {
              const key = compileExpr(t.key);
              emit(OP.SETI, obj, key, v);
              freeTemp(key);
            }
            freeTemp(obj);
          } else throw new VmUnsupported('assign target');
        });
        if (multiBase >= 0) freeConsecutive(multiBase, multiWant);
        else vals.forEach((v) => { if (v >= 0) freeTemp(v); });
        nilRegs.forEach(freeTemp);
        break;
      }
      case 'Compound': {
        const readT = () => {
          if (s.target.type === 'Name') {
            const reg = lookup(s.target.name);
            if (reg !== null) return reg;
            const r = allocTemp(); emit(OP.GETG, r, addK(s.target.name, 's')); return r;
          }
          return compileExpr(s.target);
        };
        const l = readT();
        const r = compileExpr(s.value);
        const out = allocTemp();
        const map = { '+': OP.ADD, '-': OP.SUB, '*': OP.MUL, '/': OP.DIV, '%': OP.MOD, '^': OP.POW, '..': OP.CONCAT };
        if (!(s.op in map)) throw new VmUnsupported(`compound ${s.op}`);
        emit(map[s.op], out, l, r);
        writeTarget(s.target, out);
        freeTemp(out); freeTemp(l); freeTemp(r);
        break;
      }
      case 'ExprStat': {
        if (s.expr.type === 'Call') compileCall(s.expr, false);
        else if (s.expr.type === 'MethodCall') compileMethodCall(s.expr, false);
        else throw new VmUnsupported('expr statement');
        break;
      }
      case 'Do': pushScope(); s.body.forEach(compileStat); popScope(); break;
      case 'While': {
        const top = code.length;
        const cond = compileExpr(s.cond);
        const exit = emit(OP.JMPF, cond, 0);
        freeTemp(cond);
        const L = { breaks: [], continues: [] };
        loopStack.push(L);
        pushScope(); s.body.forEach(compileStat); popScope();
        loopStack.pop();
        for (const c of L.continues) jumpTo(c, top);
        emit(OP.JMP, 0, 0);
        jumpTo(code.length - 1, top);
        jumpHere(exit);
        for (const b of L.breaks) jumpHere(b);
        break;
      }
      case 'Repeat': {
        const bodyTop = code.length;
        const L = { breaks: [], continues: [] };
        loopStack.push(L);
        pushScope(); s.body.forEach(compileStat); popScope();
        loopStack.pop();
        const contT = code.length;
        for (const c of L.continues) jumpTo(c, contT);
        const cond = compileExpr(s.cond);
        const j = emit(OP.JMPT, cond, 0);
        freeTemp(cond);
        jumpTo(j, bodyTop);
        for (const b of L.breaks) jumpHere(b);
        break;
      }
      case 'NumFor': compileNumFor(s); break;
      case 'GenFor': compileGenFor(s); break;
      case 'If': compileIf(s); break;
      case 'Return': {
        if (s.exprs.length === 0) { emit(OP.RET, 1, 0); break; }
        const last = s.exprs[s.exprs.length - 1];
        const lastMulti = last.type === 'Call' || last.type === 'MethodCall';
        if (s.exprs.length === 1 && lastMulti) {
          const r = compileExpr(last, true);
          emit(OP.RET, r, 0);
          break;
        }
        // last expr may be multret call: return fixed..., results...
        if (lastMulti && s.exprs.length > 1) {
          const fixedCount = s.exprs.length - 1;
          const fixedRegs = s.exprs.slice(0, -1).map((e) => compileExpr(e, false));
          const mrBase = compileExpr(last, true);
          const base = allocConsecutive(fixedCount);
          fixedRegs.forEach((r, i) => { if (r !== base + i) { emit(OP.MOVE, base + i, r); freeTemp(r); } });
          emit(OP.MOVER, base + fixedCount, mrBase, 0);
          freeTemp(mrBase);
          emit(OP.ADJMR, fixedCount, 0, 0);
          emit(OP.RET, base, 0);
          freeConsecutive(base, fixedCount);
          break;
        }
        const regs = s.exprs.map((e) => compileExpr(e, false));
        const base = allocConsecutive(regs.length);
        regs.forEach((r, i) => { if (r !== base + i) { emit(OP.MOVE, base + i, r); freeTemp(r); } });
        emit(OP.RET, base, regs.length);
        freeConsecutive(base, regs.length);
        break;
      }
      case 'Break': {
        if (!loopStack.length) throw new VmUnsupported('break outside loop');
        loopStack[loopStack.length - 1].breaks.push(emit(OP.JMP, 0, 0));
        break;
      }
      case 'Continue': {
        if (!loopStack.length) throw new VmUnsupported('continue outside loop');
        loopStack[loopStack.length - 1].continues.push(emit(OP.JMP, 0, 0));
        break;
      }
      default: throw new VmUnsupported(`stat ${s.type}`);
    }
  }

  function writeTarget(t, v) {
    if (t.type === 'Name') {
      const reg = lookup(t.name);
      if (reg !== null) emit(OP.MOVE, reg, v);
      else emit(OP.SETG, addK(t.name, 's'), v);
    } else {
      const obj = compileExpr(t.obj);
      if (t.key.type === 'String' || t.key.type === 'Number') {
        emit(OP.SETF, obj, addK(t.key.value, t.key.type === 'String' ? 's' : 'f'), v);
      } else {
        const key = compileExpr(t.key);
        emit(OP.SETI, obj, key, v);
        freeTemp(key);
      }
      freeTemp(obj);
    }
  }

  function compileIf(s) {
    // fail_jmp (cond false) → next clause start (or else start / end)
    // over_jmp (body finished) → end (skip remaining clauses)
    let pendingFail = null;
    const overPatches = [];
    for (let i = 0; i < s.clauses.length; i++) {
      if (pendingFail !== null) {
        code[pendingFail][2] = code.length - (pendingFail + 1);
        pendingFail = null;
      }
      const cond = compileExpr(s.clauses[i].cond);
      pendingFail = emit(OP.JMPF, cond, 0);
      freeTemp(cond);
      pushScope(); s.clauses[i].body.forEach(compileStat); popScope();
      if (i < s.clauses.length - 1) overPatches.push(emit(OP.JMP, 0, 0));
    }
    if (s.elseBody) {
      if (pendingFail !== null) {
        code[pendingFail][2] = code.length - (pendingFail + 1);
        pendingFail = null;
      }
      pushScope(); s.elseBody.forEach(compileStat); popScope();
    }
    if (pendingFail !== null) jumpHere(pendingFail);
    for (const p of overPatches) jumpHere(p);
  }

  function compileNumFor(s) {
    const start = compileExpr(s.start);
    const stop = compileExpr(s.stop);
    const step = s.step ? compileExpr(s.step) : (() => { const r = allocTemp(); emit(OP.LOADK, r, addK(1, 'f')); return r; })();
    const base = allocConsecutive(4);
    emit(OP.MOVE, base, start);
    emit(OP.MOVE, base + 1, stop);
    emit(OP.MOVE, base + 2, step);
    freeTemp(start); freeTemp(stop); freeTemp(step);
    const forp = emit(OP.FORP, base, 0);
    const bodyTop = forp + 1;
    pushScope();
    scopes[scopes.length - 1].set(s.var, base + 3);
    const L = { breaks: [], continues: [] };
    loopStack.push(L);
    s.body.forEach(compileStat);
    loopStack.pop();
    const forl = emit(OP.FORL, base, 0);
    code[forp][3] = code.length - (forp + 1);
    code[forl][3] = bodyTop - (forl + 1);
    for (const b of L.breaks) jumpHere(b);
    for (const c of L.continues) jumpTo(c, forl);
    popScope();
    freeConsecutive(base, 4);
  }

  function compileGenFor(s) {
    const nv = s.names.length;
    const exprRegs = s.exprs.map((e) => compileExpr(e));
    while (exprRegs.length < 3) { const r = allocTemp(); emit(OP.LOADNIL, r, 0); exprRegs.push(r); }
    const base = allocConsecutive(3 + nv);
    for (let i = 0; i < 3; i++) {
      emit(OP.MOVE, base + i, exprRegs[i]);
      freeTemp(exprRegs[i]);
    }
    const iterC = emit(OP.ITERC, base, 0, 0);
    pushScope();
    s.names.forEach((n, i) => { scopes[scopes.length - 1].set(n, base + 3 + i); });
    const L = { breaks: [], continues: [] };
    loopStack.push(L);
    s.body.forEach(compileStat);
    loopStack.pop();
    const back = emit(OP.JMP, 0, 0);
    jumpTo(back, iterC);
    code[iterC][3] = code.length - (iterC + 1);
    for (const b of L.breaks) jumpHere(b);
    for (const c of L.continues) jumpTo(c, iterC);
    popScope();
    freeConsecutive(base, 3 + nv);
  }

  paramNames.forEach((p) => declare(p));
  fn.body.forEach(compileStat);
  emit(OP.RET, 1, 0);

  return { code, K, nregs: nextReg };
}
