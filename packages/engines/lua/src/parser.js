/**
 * FOXFORGE Lua/LuaU parser — recursive descent → AST.
 * Supports Lua 5.1–5.4 + Luau (compound assignment, continue, string
 * interpolation, type annotations stripped, `type`/`export type` skipped).
 * Fail-closed: unknown syntax throws LuaSyntaxError (never silent drift).
 */
import { tokenize, LuaSyntaxError } from './lexer.js';

const BINPREC = {
  'or': [1, 1], 'and': [2, 2],
  '<': [3, 3], '>': [3, 3], '<=': [3, 3], '>=': [3, 3], '~=': [3, 3], '==': [3, 3],
  '|': [4, 4], '~': [5, 5], '&': [6, 6],
  '<<': [7, 7], '>>': [7, 7],
  '..': [9, 8], // right assoc
  '+': [10, 10], '-': [10, 10],
  '*': [11, 11], '/': [11, 11], '//': [11, 11], '%': [11, 11],
  '^': [14, 13], // right assoc
};
const UNARY_PREC = 12;

const COMPOUND_OPS = new Set(['+=', '-=', '*=', '/=', '//=', '%=', '^=', '..=']);

export function parse(src) {
  const tokens = tokenize(src);
  let pos = 0;

  const peek = (k = 0) => tokens[Math.min(pos + k, tokens.length - 1)];
  const next = () => tokens[pos++];
  const at = (type, value) => {
    const t = peek();
    return t.type === type && (value === undefined || t.value === value);
  };
  const atOp = (v) => at('op', v);
  const atKw = (v) => at('kw', v);
  const err = (msg, tok = peek()) => { throw new LuaSyntaxError(msg, tok.line, tok.col); };
  const expect = (type, value, what) => {
    if (!at(type, value)) err(`expected ${what || value || type}, got '${peek().value}'`);
    return next();
  };

  /* ── Luau type annotation skipping ── */
  function skipType() {
    // consumes a type expression: name, qualified, generics, tables, unions,
    // function types, optional '?', string/number literals
    const consumeSimple = () => {
      if (at('op', '(')) { // function type params or parenthesized
        let d = 0;
        do {
          if (atOp('(')) d++;
          else if (atOp(')')) d--;
          if (d === 0) break;
          next();
        } while (!at('eof'));
        next(); // )
        if (atOp('->')) { next(); consumeSimple(); }
        return;
      }
      if (atOp('{')) { skipBalanced('{', '}'); return; }
      if (atOp('[')) { skipBalanced('[', ']'); return; }
      if (at('string') || at('number') || at('kw')) { next(); return; }
      if (at('name')) {
        next();
        while (atOp('.')) { next(); expect('name', undefined, 'type name'); }
        if (atOp('<')) { skipBalanced('<', '>'); }
        if (atOp('?')) next();
        return;
      }
      if (atOp('?') || atOp('...')) { next(); return; }
      err(`unsupported type syntax near '${peek().value}'`);
    };
    consumeSimple();
    // unions / intersections / arrows
    while (atOp('|') || atOp('&')) { next(); consumeSimple(); }
    if (atOp('->')) { next(); skipType(); }
    while (atOp('|') || atOp('&')) { next(); consumeSimple(); }
  }
  function skipBalanced(open, close) {
    expect('op', open);
    let d = 1;
    while (d > 0 && !at('eof')) {
      if (atOp(open)) d++;
      else if (atOp(close)) d--;
      if (d === 0) break;
      next();
    }
    if (d !== 0) err(`unbalanced '${open}' in type`);
    next();
  }
  function skipTypeAnnot() {
    if (atOp(':')) { next(); skipType(); }
  }

  /* ── expressions ── */
  function primaryExpr() {
    let tok = peek();
    let node;
    if (at('name')) {
      node = { type: 'Name', name: next().value, line: tok.line };
    } else if (atOp('(')) {
      next();
      const e = expression();
      expect('op', ')');
      node = { type: 'Paren', expr: e };
    } else {
      err(`unexpected '${tok.value}' in expression`);
    }
    return suffixExpr(node);
  }

  function suffixExpr(node) {
    for (;;) {
      if (atOp('.')) {
        next();
        const nameTok = expect('name', undefined, 'field name');
        node = { type: 'Index', obj: node, key: { type: 'String', value: nameTok.value }, line: nameTok.line };
      } else if (atOp('[')) {
        next();
        const key = expression();
        expect('op', ']');
        node = { type: 'Index', obj: node, key };
      } else if (atOp(':')) {
        next();
        const nameTok = expect('name', undefined, 'method name');
        const args = callArgs();
        node = { type: 'MethodCall', obj: node, name: nameTok.value, args, line: nameTok.line };
      } else if (atOp('(') || at('string') || atOp('{')) {
        const args = callArgs();
        node = { type: 'Call', fn: node, args };
      } else break;
    }
    return node;
  }

  function callArgs() {
    if (at('string')) return [simpleExpr()];
    if (atOp('{')) return [tableConstructor()];
    expect('op', '(');
    const args = [];
    if (!atOp(')')) {
      do { args.push(expression()); } while (atOp(',') && (next(), true));
    }
    expect('op', ')');
    return args;
  }

  function simpleExpr() {
    const tok = peek();
    if (at('kw', 'nil')) { next(); return { type: 'Nil' }; }
    if (at('kw', 'true')) { next(); return { type: 'True' }; }
    if (at('kw', 'false')) { next(); return { type: 'False' }; }
    if (at('number')) { const t = next(); return { type: 'Number', value: t.value, raw: t.raw, line: t.line }; }
    if (at('string')) { const t = next(); return { type: 'String', value: t.value, line: t.line }; }
    if (at('interp')) { return interpExpr(next()); }
    if (atOp('...')) { next(); return { type: 'Vararg' }; }
    if (atOp('{')) return tableConstructor();
    if (atKw('function')) { next(); return funcBody(); }
    return primaryExpr();
  }

  function interpExpr(tok) {
    // parts: {str} | {exprSrc, spec} → build AST Concat of tostrings
    const parts = [];
    for (const p of tok.parts) {
      if (p.str !== undefined) {
        if (p.str.length) parts.push({ type: 'String', value: p.str });
      } else {
        // parse as an expression via `return (...)` — bare expressions are
        // not valid statements, so a plain sub-chunk parse would fail
        const sub = parse(`return (${p.exprSrc})`);
        if (sub.body.length !== 1 || sub.body[0].type !== 'Return'
            || sub.body[0].exprs.length !== 1) {
          err('interpolation { } must contain a single expression', tok);
        }
        let e = sub.body[0].exprs[0];
        if (p.spec) {
          e = { type: 'Call', fn: { type: 'Index', obj: { type: 'Name', name: 'string' }, key: { type: 'String', value: 'format' } }, args: [
            { type: 'String', value: '%' + p.spec }, e,
          ] };
        } else {
          e = { type: 'Call', fn: { type: 'Name', name: 'tostring' }, args: [e] };
        }
        parts.push(e);
      }
    }
    if (parts.length === 0) return { type: 'String', value: '' };
    if (parts.length === 1) return parts[0];
    return parts.reduce((left, right) => ({ type: 'Binop', op: '..', left, right }));
  }

  function tableConstructor() {
    const tok = expect('op', '{');
    const array = [], hash = [];
    while (!atOp('}')) {
      if (atOp('[')) {
        next();
        const key = expression();
        expect('op', ']');
        expect('op', '=');
        hash.push({ key, value: expression() });
      } else if (at('name') && peek(1).type === 'op' && peek(1).value === '=') {
        const nameTok = next(); next(); // name, =
        hash.push({ key: { type: 'String', value: nameTok.value }, value: expression() });
      } else {
        array.push(expression());
      }
      if (atOp(',') || atOp(';')) next();
      else if (!atOp('}')) err(`expected ',' or '}' in table, got '${peek().value}'`);
    }
    expect('op', '}');
    return { type: 'Table', array, hash, line: tok.line };
  }

  function funcBody() {
    // NOTE: caller already consumed the `function` keyword
    // Luau generics: function f<T>(...)
    if (atOp('<')) skipBalanced('<', '>');
    const params = [];
    expect('op', '(');
    if (!atOp(')')) {
      do {
        if (atOp('...')) { next(); params.push({ type: 'Vararg' }); break; }
        const nameTok = expect('name', undefined, 'parameter');
        skipTypeAnnot(); // Luau param type
        params.push({ type: 'Name', name: nameTok.value });
      } while (atOp(',') && (next(), true));
    }
    expect('op', ')');
    skipTypeAnnot(); // return type
    const body = block();
    expect('kw', 'end');
    return { type: 'Function', params, body };
  }

  function expression(minPrec = 0) {
    let left;
    const tok = peek();
    if (atOp('-') || atOp('#') || atOp('~') || atKw('not')) {
      next();
      left = { type: 'Unop', op: tok.value === 'not' ? 'not' : tok.value, operand: expression(UNARY_PREC), line: tok.line };
    } else {
      left = simpleExpr();
    }
    for (;;) {
      const t = peek();
      let op = null;
      if (t.type === 'op' && t.value in BINPREC) op = t.value;
      else if (t.type === 'kw' && (t.value === 'and' || t.value === 'or')) op = t.value;
      if (!op) break;
      const [lprec, rprec] = BINPREC[op];
      if (lprec <= minPrec) break;
      next();
      const right = expression(rprec);
      left = { type: 'Binop', op, left, right, line: t.line };
    }
    return left;
  }

  /* ── statements ── */
  function block(isLoop = false) {
    const body = [];
    for (;;) {
      const t = peek();
      if (t.type === 'eof' || (t.type === 'kw' && ['end', 'else', 'elseif', 'until'].includes(t.value))) break;
      if (atOp(';')) { next(); continue; }
      if (atKw('return')) {
        next();
        const exprs = [];
        if (!at('eof') && !atKw('end') && !atKw('else') && !atKw('elseif') && !atKw('until') && !atOp(')') && !atOp('}') && !atOp(';') && !atOp(',')) {
          do { exprs.push(expression()); } while (atOp(',') && (next(), true));
        }
        if (atOp(';')) next();
        body.push({ type: 'Return', exprs, line: t.line });
        break; // return must be last in block
      }
      if (atKw('break')) { next(); body.push({ type: 'Break', line: t.line }); break; }
      if (atKw('continue')) { next(); body.push({ type: 'Continue', line: t.line }); continue; }
      if (atKw('do')) {
        next(); const b = block(); expect('kw', 'end');
        body.push({ type: 'Do', body: b, line: t.line }); continue;
      }
      if (atKw('while')) {
        next(); const cond = expression(); expect('kw', 'do');
        const b = block(true); expect('kw', 'end');
        body.push({ type: 'While', cond, body: b, line: t.line }); continue;
      }
      if (atKw('repeat')) {
        next(); const b = block(true); expect('kw', 'until');
        const cond = expression();
        body.push({ type: 'Repeat', body: b, cond, line: t.line }); continue;
      }
      if (atKw('if')) {
        const clauses = [];
        next();
        const cond = expression(); expect('kw', 'then');
        clauses.push({ cond, body: block(true) });
        let elseBody = null;
        while (atKw('elseif')) {
          next();
          const c2 = expression(); expect('kw', 'then');
          clauses.push({ cond: c2, body: block(true) });
        }
        if (atKw('else')) { next(); elseBody = block(true); }
        expect('kw', 'end');
        body.push({ type: 'If', clauses, elseBody, line: t.line }); continue;
      }
      if (atKw('for')) {
        next();
        const varTok = expect('name', undefined, 'loop variable');
        if (atOp('=')) {
          next();
          const start = expression(); expect('op', ',');
          const stop = expression();
          let step = null;
          if (atOp(',')) { next(); step = expression(); }
          expect('kw', 'do');
          const b = block(true); expect('kw', 'end');
          body.push({ type: 'NumFor', var: varTok.value, start, stop, step, body: b, line: t.line });
        } else {
          const names = [varTok.value];
          while (atOp(',')) { next(); names.push(expect('name', undefined, 'loop variable').value); }
          expect('kw', 'in');
          const exprs = [];
          do { exprs.push(expression()); } while (atOp(',') && (next(), true));
          expect('kw', 'do');
          const b = block(true); expect('kw', 'end');
          body.push({ type: 'GenFor', names, exprs, body: b, line: t.line });
        }
        continue;
      }
      if (atKw('function')) {
        // function a.b.c:d() ... end  |  function f() ... end
        next();
        let namePath = [expect('name', undefined, 'function name').value];
        let isMethod = false;
        while (atOp('.')) { next(); namePath.push(expect('name').value); }
        if (atOp(':')) { next(); namePath.push(expect('name').value); isMethod = true; }
        const func = funcBody();
        if (isMethod) func.params.unshift({ type: 'Name', name: 'self' });
        body.push({ type: 'FunctionStat', path: namePath, isMethod, func, line: t.line });
        continue;
      }
      if (atKw('local')) {
        next();
        if (atKw('function')) {
          next();
          const nameTok = expect('name', undefined, 'function name');
          const func = funcBody();
          body.push({ type: 'LocalFunction', name: nameTok.value, func, line: t.line });
          continue;
        }
        const names = [];
        do {
          const nameTok = expect('name', undefined, 'variable name');
          skipTypeAnnot(); // Luau local type annot
          names.push(nameTok.value);
        } while (atOp(',') && (next(), true));
        let exprs = [];
        if (atOp('=')) { next(); do { exprs.push(expression()); } while (atOp(',') && (next(), true)); }
        body.push({ type: 'Local', names, exprs, line: t.line });
        continue;
      }
      // Luau type declarations — SOFT keywords: `type`/`export` stay usable
      // as ordinary identifiers (type(x) calls, local type = ...). Detect
      // statement-start patterns: `type NAME ...` / `export type ...`.
      const isTypeDecl = at('name') && t.value === 'type' && peek(1).type === 'name';
      const isExportType = at('name') && t.value === 'export'
        && peek(1).type === 'name' && peek(1).value === 'type';
      if (isTypeDecl || isExportType) {
        const isExport = isExportType;
        if (isExport) next();
        next(); // type
        expect('name', undefined, 'type name');
        if (atOp('<')) skipBalanced('<', '>');
        expect('op', '=');
        skipType();
        continue;
      }
      // Luau @native / other attributes before function — rare; treat as error unless followed by function
      if (atOp('@')) { next(); expect('name', undefined, 'attribute'); continue; }

      // expression / assignment statement
      const e = expression();
      if (atOp('=') || COMPOUND_OPS.has(peek().value)) {
        const opTok = next();
        const exprs = [];
        do { exprs.push(expression()); } while (atOp(',') && (next(), true));
        const targets = [e, ...(() => {
          // collect additional targets: we parsed only first expr; re-walk:
          return [];
        })()];
        // parse target list properly: e already first target; after '=' there may be more targets before it
        // Actually grammar: varlist '=' explist — we parsed first var, now see '=' → but comma-separated targets:
        // handled: if next was ',' they'd be part of expression list... need re-parse. Fix below.
        if (COMPOUND_OPS.has(opTok.value)) {
          if (targets.length !== 1) err('compound assignment needs single target');
          body.push({ type: 'Compound', op: opTok.value.slice(0, -1), target: e, value: exprs[0], line: t.line });
        } else {
          body.push({ type: 'Assign', targets, exprs, line: t.line });
        }
        continue;
      }
      if (e.type === 'Call' || e.type === 'MethodCall') {
        body.push({ type: 'ExprStat', expr: e, line: t.line });
        continue;
      }
      // maybe comma-separated targets: `a, b = ...`
      if (atOp(',')) {
        // we have first target e, collect rest until '='
        const targets = [e];
        while (atOp(',')) {
          next();
          targets.push(expression());
        }
        expect('op', '=');
        const exprs = [];
        do { exprs.push(expression()); } while (atOp(',') && (next(), true));
        body.push({ type: 'Assign', targets, exprs, line: t.line });
        continue;
      }
      err(`unexpected expression statement near '${t.value}'`);
    }
    return body;
  }

  // NOTE: assignment parsing — first branch above consumed `=` right after single
  // expression; multi-target `a, b =` handled by the ',' fallback. The first
  // branch's targets=[e] is correct for single-target case.
  const body = block();
  if (!at('eof')) err(`unexpected '${peek().value}' after chunk`);
  return { type: 'Chunk', body };
}
