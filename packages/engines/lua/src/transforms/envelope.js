/**
 * Semantic checksum envelope + hidden watermark (§3.3).
 *
 * - build-id watermark embedded in the DATA layer (decoded local; feeds the
 *   check so it isn't dead code → traceable leaks)
 * - runtime invariant: hash(decoded watermark) == expected. The watermark
 *   decodes through the string decoder, so patching seed/decoder/key
 *   material flips the check
 * - fail-closed = LIMBO decoy (original body skipped, no loud error)
 *
 * Hash is arithmetic-only (Lua 5.1-safe): h = (h*31 + b) % HASH_MOD
 */
import { xorEncode } from './strings.js';

/**
 * Arithmetic hash — MUST stay int32-safe on both sides:
 * fengari (our oracle) implements Lua5.3 int*int via Math.imul (wraps at
 * 32 bit), so every product is kept < 2^31: M*31 < 2^31 with M=6700417.
 * Real Lua 5.1/5.3/LuaJIT/Luau are all fine with the same formula.
 */
export const HASH_MOD = 6700417;
export function fnvish(s) {
  let h = 5381;
  const buf = Buffer.from(s, 'utf8');
  for (const b of buf) h = (h * 31 + b) % HASH_MOD;
  return h;
}

/**
 * @param {object} chunk parsed chunk (string decoder already prepended)
 * @param {{seed:number, stringCount:number, buildId:string}} opts
 */
export function envelope(chunk, { seed, stringCount, buildId, decoderName = '_S' }) {
  const wmPlain = `FFWM|${seed.toString(36)}|${stringCount}|${buildId}`;
  const slot = 900000 + (seed % 99991);
  const ct = xorEncode(wmPlain, seed, slot);
  const ctStr = Buffer.from(ct).toString('latin1');
  const expected = fnvish(wmPlain);

  const wm = { type: 'Name', name: '_wm' };
  const hs = { type: 'Name', name: '_hs' };

  // local _wm = _S(ct, slot)
  const declWm = {
    type: 'Local', names: ['_wm'],
    exprs: [{ type: 'Call', fn: { type: 'Name', name: decoderName }, args: [
      { type: 'String', value: ctStr, _ct: true },
      { type: 'Number', value: slot },
    ] }],
  };
  // local _hs = 5381
  const declHs = { type: 'Local', names: ['_hs'], exprs: [{ type: 'Number', value: 5381 }] };
  // for i = 1, #_wm do _hs = (_hs * 31 + _wm:byte(i)) % HASH_MOD end
  const loop = {
    type: 'NumFor', var: 'i',
    start: { type: 'Number', value: 1 },
    stop: { type: 'Unop', op: '#', operand: wm },
    step: null,
    body: [{
      type: 'Assign', targets: [hs],
      exprs: [{
        type: 'Binop', op: '%',
        left: {
          type: 'Binop', op: '+',
          left: {
            type: 'Binop', op: '*',
            left: { type: 'Binop', op: '*', left: hs, right: { type: 'Number', value: 31 } },
            right: { type: 'Number', value: 1 },
          },
          right: { type: 'MethodCall', obj: wm, name: 'byte', args: [{ type: 'Name', name: 'i' }] },
        },
        right: { type: 'Number', value: HASH_MOD },
      }],
    }],
  };
  // NOTE: (_hs * 31 * 1 + byte) — the *1 keeps tree balanced; hash formula
  // must match fnvish(): h*31 + b. Rebuild precisely:
  loop.body[0].exprs[0].left.left = {
    type: 'Binop', op: '*',
    left: { type: 'Binop', op: '*', left: hs, right: { type: 'Number', value: 31 } },
    right: { type: 'Number', value: 1 },
  };
  // actually correct expression: (_hs * 31 + byte) — fix by direct construction:
  loop.body[0].exprs[0] = {
    type: 'Binop', op: '%',
    left: {
      type: 'Binop', op: '+',
      left: { type: 'Binop', op: '*', left: hs, right: { type: 'Number', value: 31 } },
      right: { type: 'MethodCall', obj: wm, name: 'byte', args: [{ type: 'Name', name: 'i' }] },
    },
    right: { type: 'Number', value: HASH_MOD },
  };

  // local _intact = (_hs == expected)
  const declIntact = {
    type: 'Local', names: ['_intact'],
    exprs: [{ type: 'Binop', op: '==', left: hs, right: { type: 'Number', value: expected } }],
  };

  // decoy limbo (silent wrong-behavior profile)
  const decoy = [
    { type: 'Local', names: ['_d0', '_d1'], exprs: [{ type: 'Number', value: 0 }, { type: 'Number', value: 0 }] },
    { type: 'Assign', targets: [{ type: 'Name', name: '_d0' }], exprs: [{ type: 'Binop', op: '+', left: { type: 'Name', name: '_d1' }, right: { type: 'Number', value: 0 } }] },
  ];

  // caller assembles: [decoder…, _oz?, declWm, declHs, loop, declIntact, wrap]
  // (envelope must NOT swallow the decoder preamble into the if-branch)
  const wrap = {
    type: 'If',
    clauses: [{ cond: { type: 'Name', name: '_intact' }, body: chunk.body }],
    elseBody: decoy,
  };

  return { preamble: [declWm, declHs, loop, declIntact], wrap, expected, wmPlain };
}
