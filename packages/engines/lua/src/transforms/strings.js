/**
 * Lazy string encryption (§3.2 rules):
 *  - NO string-array, NO classic central decoder table
 *  - ciphertext inline at each use site: _S("ct", slot)
 *  - decoder is a local closure with per-build seed; keystream = pure
 *    f(seed, slot, i) so decode is order-independent (correct), while the
 *    file itself contains zero plaintext literals (static scan clean)
 *  - slot ids unique per occurrence → same text at two sites differs
 *
 * Keystream uses pure arithmetic (Lua 5.1-compatible: no bit32 required).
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

/** JS mirror of Lua keyByte — keep in sync with DECODER_SRC */
export function keyByte(seed, slot, i) {
  let x = (seed + slot * 131 + i * 197) % 256;
  x = (x * 31 + 7) % 256;
  return x;
}

export function xorEncode(plaintext, seed, slot) {
  // UTF-8 BYTES — matches what a Lua interpreter stores for the literal
  const buf = Buffer.from(plaintext, 'utf8');
  const out = Buffer.alloc(buf.length);
  for (let i = 0; i < buf.length; i++) {
    out[i] = buf[i] ^ keyByte(seed, slot, i + 1);
  }
  return out;
}

export const decoderSource = (seed, name = '_S') => `
local _sd = ${seed}
local _m = {}
local _C
local function _bx(a, b)
  local r, v = 0, 1
  for _ = 1, 8 do
    local aa, bb = a % 2, b % 2
    if aa ~= bb then r = r + v end
    a = (a - aa) / 2
    b = (b - bb) / 2
    v = v * 2
  end
  return r
end
local function ${name}(ct, n)
  local hit = _m[n]
  if hit ~= nil then return hit end
  if not _C then
    _C = {}
    for i = 0, 255 do _C[i] = string.char(i) end
  end
  local out = {}
  for i = 1, #ct do
    local x = (_sd + n * 131 + i * 197) % 256
    x = (x * 31 + 7) % 256
    out[i] = _C[_bx(ct:byte(i), x)]
  end
  local s = table.concat(out)
  _m[n] = s
  return s
end
`;

/**
 * Replace string literals with _S(...) calls; prepend decoder decls.
 * Skips: Index keys (field access), table-constructor hash keys.
 *
 * Slots MUST be unique per occurrence: the decoder memoizes plaintext per
 * slot (decode-once cache — hot loops decode once, then table lookup), so
 * two different ciphertexts sharing a slot would corrupt each other.
 * Slot ranges: (counter * 8) + [0..6] → disjoint blocks [8..14], [16..22]…
 * (reserved regions: envelope ≈ 900000–999991, VM K-pool ≥ 2000000).
 */
export function encryptStrings(chunk, seed, decoderName = '_S', skipSet = null) {
  const rand = mulberry32(seed ^ 0x5eed);
  let slot = 0;
  let count = 0;

  const isFieldKey = (e) => e.type === 'Index' && e.key === e; // marker unused

  function walkExpr(e, opts = {}) {
    if (!e) return e;
    switch (e.type) {
      case 'String': {
        if (opts.skipString) return e;
        count++;
        const s = (++slot) * 8 + Math.floor(rand() * 7); // disjoint unique slots
        const ct = xorEncode(e.value, seed, s);
        // represent ct as binary-safe Lua string via placeholder node:
        // printer will emit quoteString of latin1-decoded buffer
        const ctStr = Buffer.from(ct).toString('latin1');
        return { type: 'Call', fn: { type: 'Name', name: decoderName }, args: [
          { type: 'String', value: ctStr, _ct: true },
          { type: 'Number', value: s },
        ] };
      }
      case 'Name': return e;
      case 'Paren': e.expr = walkExpr(e.expr); return e;
      case 'Index': {
        e.obj = walkExpr(e.obj);
        e.key = walkExpr(e.key, { skipString: true }); // field names stay
        return e;
      }
      case 'Call': e.fn = walkExpr(e.fn); e.args = e.args.map((a) => walkExpr(a)); return e;
      case 'MethodCall': e.obj = walkExpr(e.obj); e.args = e.args.map((a) => walkExpr(a)); return e;
      case 'Function': e.body.forEach(walkStat); return e;
      case 'Table': {
        e.array = e.array.map((a) => walkExpr(a));
        e.hash = e.hash.map((h) => ({ key: walkExpr(h.key, { skipString: true }), value: walkExpr(h.value) }));
        return e;
      }
      case 'Binop': e.left = walkExpr(e.left); e.right = walkExpr(e.right); return e;
      case 'Unop': e.operand = walkExpr(e.operand); return e;
      case 'Number': case 'Nil': case 'True': case 'False': case 'Vararg':
        return e;
      default: throw new Error(`strings: unknown expr ${e.type}`);
    }
  }

  function walkStat(s) {
    switch (s.type) {
      case 'Local': s.exprs = s.exprs.map((e) => walkExpr(e)); break;
      case 'Assign': s.exprs = s.exprs.map((e) => walkExpr(e)); s.targets = s.targets.map((t) => walkExpr(t)); break;
      case 'Compound': s.value = walkExpr(s.value); s.target = walkExpr(s.target); break;
      case 'ExprStat': s.expr = walkExpr(s.expr); break;
      case 'Do': s.body.forEach(walkStat); break;
      case 'While': s.cond = walkExpr(s.cond); s.body.forEach(walkStat); break;
      case 'Repeat': s.body.forEach(walkStat); s.cond = walkExpr(s.cond); break;
      case 'NumFor': s.start = walkExpr(s.start); s.stop = walkExpr(s.stop); if (s.step) s.step = walkExpr(s.step); s.body.forEach(walkStat); break;
      case 'GenFor': s.exprs = s.exprs.map((e) => walkExpr(e)); s.body.forEach(walkStat); break;
      case 'If': s.clauses.forEach((cl) => { cl.cond = walkExpr(cl.cond); cl.body.forEach(walkStat); }); if (s.elseBody) s.elseBody.forEach(walkStat); break;
      case 'FunctionStat': if (!skipSet || !skipSet.has(s)) s.func.body.forEach(walkStat); break;
      case 'LocalFunction': if (!skipSet || !skipSet.has(s)) s.func.body.forEach(walkStat); break;
      case 'Return': s.exprs = s.exprs.map((e) => walkExpr(e)); break;
      case 'Break': case 'Continue': break;
      default: throw new Error(`strings: unknown stat ${s.type}`);
    }
  }

  chunk.body.forEach(walkStat);
  return { chunk, count, seed };
}
