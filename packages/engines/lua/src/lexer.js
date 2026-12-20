/**
 * FOXFORGE Lua/LuaU lexer — Lua 5.1–5.4 + Luau extras.
 * Tokens carry {type, value, line, col}. Fail-closed on unknown syntax.
 */

const KEYWORDS = new Set([
  'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function',
  'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return',
  'then', 'true', 'until', 'while', 'continue', // continue = Luau
]);

// all operators; matched longest-first at runtime (compound ops beat prefixes)
const OPERATORS = [
  '...', '..', '==', '~=', '<=', '>=', '//=', '<<', '>>', '::', '->',
  '+=', '-=', '*=', '/=', '%=', '^=', '..=',
  '//', '+', '-', '*', '/', '%', '^', '#', '<', '>', '=', '(', ')', '{', '}',
  '[', ']', ';', ':', ',', '.', '@', '?',
  '&', '|', '~', // Luau bitwise: and/or/xor (binary); '~' also unary not
];
OPERATORS.sort((a, b) => b.length - a.length);

export class LuaSyntaxError extends Error {
  constructor(msg, line, col) {
    super(`[lua:${line}:${col}] ${msg}`);
    this.line = line; this.col = col;
  }
}

export function tokenize(src) {
  const tokens = [];
  let i = 0, line = 1, col = 1;
  const n = src.length;

  const advance = (k = 1) => {
    for (let j = 0; j < k; j++) {
      if (src[i] === '\n') { line++; col = 1; } else col++;
      i++;
    }
  };
  const peek = (k = 0) => src[i + k];

  // long-bracket level: [[=*[ , returns level or -1
  const longBracket = (at) => {
    if (src[at] !== '[') return -1;
    let j = at + 1, eq = 0;
    while (src[j] === '=') { eq++; j++; }
    return src[j] === '[' ? eq : -1;
  };
  const readLongString = (level) => {
    advance(2 + level); // consume [= [
    if (peek() === '\n') advance(); // Lua skips first newline
    let out = '';
    while (i < n) {
      const lv = longBracket(i);
      if (lv === level) {
        // closing =*]
        let j = i + 1, eq = 0;
        while (src[j] === '=') { eq++; j++; }
        if (src[j] === ']') { advance(2 + level); return out; }
      }
      out += src[i]; advance();
    }
    throw new LuaSyntaxError('unterminated long string/comment', line, col);
  };

  while (i < n) {
    const ch = peek();

    // whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { advance(); continue; }

    // comments
    if (ch === '-' && peek(1) === '-') {
      advance(2);
      const lv = longBracket(i);
      if (lv >= 0) { readLongString(lv); continue; }
      while (i < n && peek() !== '\n') advance();
      continue;
    }

    const startLine = line, startCol = col;

    // long string
    const lv = longBracket(i);
    if (lv >= 0) {
      const value = readLongString(lv);
      tokens.push({ type: 'string', value, line: startLine, col: startCol });
      continue;
    }

    // short strings
    if (ch === '"' || ch === "'") {
      const quote = ch; advance();
      let value = '';
      while (i < n && peek() !== quote) {
        if (peek() === '\\') {
          advance();
          const e = peek();
          const map = { n: '\n', t: '\t', r: '\r', a: '\a', b: '\b', f: '\f', v: '\v', '\\': '\\', '"': '"', "'": "'" };
          if (e in map) { value += map[e]; advance(); }
          else if (e === 'x') {
            advance();
            const hex = src.slice(i, i + 2);
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new LuaSyntaxError('bad \\x escape', line, col);
            value += String.fromCharCode(parseInt(hex, 16)); advance(2);
          } else if (e >= '0' && e <= '9') {
            let num = '';
            for (let k = 0; k < 3 && peek() >= '0' && peek() <= '9'; k++) { num += peek(); advance(); }
            value += String.fromCharCode(parseInt(num, 8));
          } else if (e === '\n') { value += '\n'; advance(); }
          else { value += e; advance(); }
        } else if (peek() === '\n') throw new LuaSyntaxError('unterminated string', line, col);
        else { value += src[i]; advance(); }
      }
      if (i >= n) throw new LuaSyntaxError('unterminated string', startLine, startCol);
      advance(); // closing quote
      tokens.push({ type: 'string', value, line: startLine, col: startCol });
      continue;
    }

    // Luau backtick string-interpolation → emit special token (parser builds Concat)
    if (ch === '`') {
      advance();
      const parts = []; // {str} | {exprSrc}
      let buf = '';
      while (i < n && peek() !== '`') {
        if (peek() === '\\') {
          advance();
          const e = peek();
          const map = { n: '\n', t: '\t', r: '\\', '`': '`', '{': '{' };
          buf += map[e] ?? e;
          advance();
        } else if (peek() === '{') {
          if (buf) { parts.push({ str: buf }); buf = ''; }
          advance();
          let depth = 1, expr = '';
          while (i < n && depth > 0) {
            if (peek() === '{') depth++;
            else if (peek() === '}') { depth--; if (depth === 0) break; }
            expr += src[i]; advance();
          }
          if (depth !== 0) throw new LuaSyntaxError('unterminated { } in interpolated string', line, col);
          advance(); // }
          const eq = expr.indexOf('=');
          // allow trailing format spec (e.g. x=hex) — only simple forms
          let code = expr, spec = null;
          if (eq > 0 && !/[~|&^*/%+\-<>=?:]/.test(expr.slice(eq + 1))) {
            code = expr.slice(0, eq); spec = expr.slice(eq + 1).trim();
          }
          parts.push({ exprSrc: code, spec });
        } else { buf += src[i]; advance(); }
      }
      if (i >= n) throw new LuaSyntaxError('unterminated interpolated string', startLine, startCol);
      advance(); // closing `
      if (buf) parts.push({ str: buf });
      tokens.push({ type: 'interp', parts, line: startLine, col: startCol });
      continue;
    }

    // numbers
    if ((ch >= '0' && ch <= '9') || (ch === '.' && peek(1) >= '0' && peek(1) <= '9')) {
      let raw = '';
      if (ch === '0' && (peek(1) === 'x' || peek(1) === 'X')) {
        raw = src.slice(i, i + 2); advance(2);
        while (/[0-9a-fA-F]/.test(peek() || '')) { raw += src[i]; advance(); }
        if (peek() === '.') { raw += '.'; advance(); while (/[0-9a-fA-F]/.test(peek() || '')) { raw += src[i]; advance(); } }
        if (peek() === 'p' || peek() === 'P') { raw += src[i]; advance(); if (peek() === '+' || peek() === '-') { raw += src[i]; advance(); } while (/[0-9]/.test(peek() || '')) { raw += src[i]; advance(); } }
      } else {
        while (/[0-9]/.test(peek() || '')) { raw += src[i]; advance(); }
        if (peek() === '.') { raw += '.'; advance(); while (/[0-9]/.test(peek() || '')) { raw += src[i]; advance(); } }
        if (peek() === 'e' || peek() === 'E') { raw += src[i]; advance(); if (peek() === '+' || peek() === '-') { raw += src[i]; advance(); } while (/[0-9]/.test(peek() || '')) { raw += src[i]; advance(); } }
      }
      // suffix: Luau allows trailing 'n' for number literal? (Luau has no bigint; ignore)
      const value = Number(raw);
      if (Number.isNaN(value)) throw new LuaSyntaxError(`bad number '${raw}'`, startLine, startCol);
      tokens.push({ type: 'number', value, raw, line: startLine, col: startCol });
      continue;
    }

    // names / keywords
    if (/[A-Za-z_]/.test(ch)) {
      let name = '';
      while (i < n && /[A-Za-z0-9_]/.test(peek())) { name += src[i]; advance(); }
      tokens.push({ type: KEYWORDS.has(name) ? 'kw' : 'name', value: name, line: startLine, col: startCol });
      continue;
    }

    // operators
    let matched = false;
    for (const op of OPERATORS) {
      if (src.startsWith(op, i)) {
        // Luau '::' label vs ':' ':' — handled by parser; emit as-is
        advance(op.length);
        tokens.push({ type: 'op', value: op, line: startLine, col: startCol });
        matched = true;
        break;
      }
    }
    if (matched) continue;

    throw new LuaSyntaxError(`unexpected character '${ch}'`, startLine, startCol);
  }

  tokens.push({ type: 'eof', value: '<eof>', line, col });
  return tokens;
}
