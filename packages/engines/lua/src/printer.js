/**
 * FOXFORGE Lua printer — AST → valid Lua 5.1-compatible source.
 * (5.1 floor so output runs on LuaJIT / Luau / 5.x everywhere.)
 */

/**
 * Byte-exact Lua string literal: UTF-8 encode, then escape everything
 * outside printable ASCII as \ddd (decimal — valid on Lua 5.1/5.2/5.3/
 * LuaJIT/Luau alike; \xHH is NOT 5.1-safe). Output source stays pure ASCII.
 */
export function quoteString(s, latin1 = false) {
  const buf = Buffer.from(String(s), latin1 ? 'latin1' : 'utf8');
  let out = '"';
  for (const b of buf) {
    if (b === 0x22) out += '\\"';
    else if (b === 0x5c) out += '\\\\';
    else if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else out += '\\' + b.toString(10).padStart(3, '0');
  }
  return out + '"';
}

const BINOP_PREC = {
  'or': 1, 'and': 2,
  '<': 3, '>': 3, '<=': 3, '>=': 3, '~=': 3, '==': 3,
  '|': 4, '~': 5, '&': 6, '<<': 7, '>>': 7,
  '..': 9, '+': 10, '-': 10, '*': 11, '/': 11, '//': 11, '%': 11, '^': 14,
};

export function printChunk(chunk, indent = '') {
  // depth MUST stay numeric: `'' + 1` in JS is the STRING '1', and a long
  // digit-string coerces to an astronomically large Number in
  // String.repeat → RangeError on deep ASTs (found by the luaprotect fuzz).
  const d = typeof indent === 'number' ? indent : 0;
  return chunk.body.map((s) => printStat(s, d)).filter(Boolean).join('');
}

function ind(s, depth) { return s.split('\n').map((l, i) => (i === 0 ? l : '  '.repeat(depth) + l)).join('\n'); }

function printBlock(body, depth) {
  if (!body.length) return '';
  const d = typeof depth === 'number' ? depth : (parseInt(depth, 10) || 0);
  return body.map((s) => printStat(s, d)).filter(Boolean).join('');
}

function printStat(s, depth) {
  const pad = '  '.repeat(depth);
  switch (s.type) {
    case 'Local':
      return `${pad}local ${s.names.join(', ')}${s.exprs.length ? ' = ' + s.exprs.map((e) => printExpr(e, 0)).join(', ') : ''}\n`;
    case 'Assign':
      return `${pad}${s.targets.map((t) => printExpr(t, 0)).join(', ')} = ${s.exprs.map((e) => printExpr(e, 0)).join(', ')}\n`;
    case 'Compound':
      return `${pad}${printExpr(s.target, 0)} ${s.op}= ${printExpr(s.value, 0)}\n`;
    case 'ExprStat':
      return `${pad}${printExpr(s.expr, 0)}\n`;
    case 'Do':
      return `${pad}do\n${printBlock(s.body, depth + 1)}${pad}end\n`;
    case 'While':
      return `${pad}while ${printExpr(s.cond, 0)} do\n${printBlock(s.body, depth + 1)}${pad}end\n`;
    case 'Repeat':
      return `${pad}repeat\n${printBlock(s.body, depth + 1)}${pad}until ${printExpr(s.cond, 0)}\n`;
    case 'NumFor':
      return `${pad}for ${s.var} = ${printExpr(s.start, 0)}, ${printExpr(s.stop, 0)}${s.step ? ', ' + printExpr(s.step, 0) : ''} do\n${printBlock(s.body, depth + 1)}${pad}end\n`;
    case 'GenFor':
      return `${pad}for ${s.names.join(', ')} in ${s.exprs.map((e) => printExpr(e, 0)).join(', ')} do\n${printBlock(s.body, depth + 1)}${pad}end\n`;
    case 'If': {
      let out = `${pad}if ${printExpr(s.clauses[0].cond, 0)} then\n${printBlock(s.clauses[0].body, depth + 1)}`;
      for (let i = 1; i < s.clauses.length; i++) {
        out += `${pad}elseif ${printExpr(s.clauses[i].cond, 0)} then\n${printBlock(s.clauses[i].body, depth + 1)}`;
      }
      if (s.elseBody) out += `${pad}else\n${printBlock(s.elseBody, depth + 1)}`;
      out += `${pad}end\n`;
      return out;
    }
    case 'FunctionStat': {
      // mixed paths: `function a.b:c()` → path ['a','b','c'] isMethod →
      // must print `a.b:c` — joining the WHOLE path with one separator
      // produced `a:b:c` (invalid; found by the luaprotect fuzz)
      const p = s.path;
      const head = p.length > 1
        ? `${p.slice(0, -1).join('.')}${s.isMethod ? ':' : '.'}${p[p.length - 1]}`
        : p[0];
      // methods print with `:` — leading `self` param is implicit
      const params = s.isMethod ? s.func.params.slice(1) : s.func.params;
      return `${pad}function ${head}(${params.map(printParam).join(', ')})\n${printBlock(s.func.body, depth + 1)}${pad}end\n`;
    }
    case 'LocalFunction':
      return `${pad}local function ${s.name}(${s.func.params.map(printParam).join(', ')})\n${printBlock(s.func.body, depth + 1)}${pad}end\n`;
    case 'Return':
      return `${pad}return${s.exprs.length ? ' ' + s.exprs.map((e) => printExpr(e, 0)).join(', ') : ''}\n`;
    case 'Break':
      return `${pad}break\n`;
    case 'Continue':
      return `${pad}continue\n`; // Luau; Lua 5.1 users shouldn't hit this (parser allows, runtime must support)
    default:
      throw new Error(`printer: unknown statement ${s.type}`);
  }
}

function printParam(p) {
  return p.type === 'Vararg' ? '...' : p.name;
}

export function printExpr(e, prec = 0) {
  switch (e.type) {
    case 'Nil': return 'nil';
    case 'True': return 'true';
    case 'False': return 'false';
    case 'Number':
      // PLAN-MAX-HARDEN A2: const.js marks eligible literals `_hex` →
      // print radix-16 (integer on every target: 5.1/5.3/LuaJIT/Luau).
      if (e._hex && Number.isInteger(e.value) && e.value > 0 && e.value <= 0xffffff) {
        return '0x' + e.value.toString(16);
      }
      return e.raw !== undefined ? e.raw : String(e.value);
    case 'String': return quoteString(e.value, !!e._ct); // _ct = raw byte string (ciphertext)
    case 'Vararg': return '...';
    case 'Name': return e.name;
    case 'Paren': return '(' + printExpr(e.expr, 0) + ')';
    case 'Index': {
      const obj = printExpr(e.obj, 12);
      if (e.key.type === 'String' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(e.key.value)) {
        return `${obj}.${e.key.value}`;
      }
      return `${obj}[${printExpr(e.key, 0)}]`;
    }
    case 'Call': {
      const fnPrec = e.fn.type === 'Function' || e.fn.type === 'Binop' || e.fn.type === 'Unop' ? 12 : 11;
      const fn = printExpr(e.fn, fnPrec);
      const args = e.args.map((a) => printExpr(a, 0)).join(', ');
      // string/table args after call need parens
      const needParen = e.args.length === 1 && (e.args[0].type === 'String' || e.args[0].type === 'Table');
      return `${fn}(${needParen ? printExpr(e.args[0], 0) : args})`;
    }
    case 'MethodCall': {
      const obj = printExpr(e.obj, 12);
      const args = e.args.map((a) => printExpr(a, 0)).join(', ');
      const needParen = e.args.length === 1 && (e.args[0].type === 'String' || e.args[0].type === 'Table');
      return `${obj}:${e.name}(${needParen ? printExpr(e.args[0], 0) : args})`;
    }
    case 'Function': {
      const src = `function(${e.params.map(printParam).join(', ')})\n${printBlock(e.body, 1)}end`;
      return prec > 0 ? `(${src})` : src;
    }
    case 'Table': {
      const parts = [];
      for (const v of e.array) parts.push(printExpr(v, 0));
      for (const h of e.hash) {
        if (h.key.type === 'String' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(h.key.value)) {
          parts.push(`${h.key.value} = ${printExpr(h.value, 0)}`);
        } else {
          parts.push(`[${printExpr(h.key, 0)}] = ${printExpr(h.value, 0)}`);
        }
      }
      return `{${parts.join(', ')}}`;
    }
    case 'Binop': {
      if (e.op === '//') {
        // floor division → math.floor(a/b): valid on 5.1 / LuaJIT / Luau.
        // args print at prec 11 (same as `*` `/`) so compound exprs get parens
        const s = `math.floor(${printExpr(e.left, 11)} / ${printExpr(e.right, 11)})`;
        return prec > 11 ? `(${s})` : s;
      }
      const p = BINOP_PREC[e.op] ?? 0;
      const lprec = e.op === '..' ? p + 1 : p; // left side of right-assoc needs higher
      const rprec = e.op === '^' || e.op === '..' ? p : p + 1;
      const l = printExpr(e.left, e.op === '..' ? p + 1 : p);
      const r = printExpr(e.right, e.op === '^' || e.op === '..' ? p : p + 1);
      const needParen = p < prec;
      const s = `${l} ${e.op} ${r}`;
      return needParen ? `(${s})` : s;
    }
    case 'Unop': {
      const s = e.op === 'not' ? `not ${printExpr(e.operand, UNARY_PREC)}` : `${e.op}${printExpr(e.operand, UNARY_PREC)}`;
      return prec > UNARY_PREC ? `(${s})` : s;
    }
    default:
      throw new Error(`printer: unknown expression ${e.type}`);
  }
}
const UNARY_PREC = 12;
