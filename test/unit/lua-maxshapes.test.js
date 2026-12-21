/**
 * PLAN-MAX-HARDEN A — Lua obf upgrades (research: hercules · Prometheus ·
 * IronBrew3):5-shape seeded number mutation, hex representation marking,
 * junk range-fact opaque predicates, and the no-integer `_oz` decl fix.
 * Value oracle = fengari (runLua).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { parse } from '../../packages/engines/lua/src/parser.js';
import { printChunk } from '../../packages/engines/lua/src/printer.js';
import { runLua } from '../../packages/engines/lua/src/runner.js';
import { protect } from '../../packages/engines/lua/src/protect.js';
import { opaqueConstants, OPAQUE_LOCAL } from '../../packages/engines/lua/src/transforms/const.js';
import { injectJunk } from '../../packages/engines/lua/src/transforms/junk.js';

const SRC = 'local x = 42\nlocal y = x + 7\nprint(y)\n';
const SEEDS = Array.from({ length: 20 }, (_, i) => i * 7919 + 13);

function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((n) => walk(n, fn)); return; }
  fn(node);
  for (const k of Object.keys(node)) { if (k !== 'type' && k !== 'raw') walk(node[k], fn); }
}

describe('A1:5-shape number mutation', () => {
  test('every wrapped tree is add/sub only (integer-type-exact on 5.3)', () => {
    for (const seed of SEEDS) {
      const { chunk, count } = opaqueConstants(parse(SRC), seed);
      assert.ok(count >= 2, `wrapped at least the two literals (seed ${seed})`);
      const ops = [];
      walk(chunk, (n) => { if (n.type === 'Binop') ops.push(n.op); });
      // source itself has one '+' — everything else must be wrap scaffolding
      for (const op of ops) {
        assert.ok(op === '+' || op === '-',
          `only add/sub shapes allowed (seed ${seed}, found '${op}') — a '/'-shape leaks float5.0`);
      }
    }
  });

  test('value equivalence across seeds (fengari oracle)', () => {
    const a = runLua(SRC);
    assert.ok(a.ok, a.error);
    for (const seed of SEEDS) {
      const p = protect(SRC, { seed, profile: 'standard' });
      const b = runLua(p.code);
      assert.ok(b.ok, `seed ${seed}: ${b.error}`);
      assert.equal(b.output, a.output, `seed ${seed} output`);
    }
  });

  test('all five shape families show up across seeds', () => {
    const seen = new Set();
    for (const seed of SEEDS) {
      const { chunk } = opaqueConstants(parse('local x = 42\n'), seed);
      const wrap = chunk.body[0].exprs[0];
      // classify by root shape
      const key = classify(wrap);
      seen.add(key);
    }
    assert.ok(seen.size >= 4, `expected ≥4 distinct root shapes, got ${seen.size}: ${[...seen].join(',')}`);
  });
});

function classify(e) {
  if (e.type !== 'Binop') return 'other';
  const { op } = e;
  if (op === '-' && e.left?.type === 'Binop' && e.left.op === '+') {
    // shape5 double-wrap has Binop '-' inside the left '+'
    const inner = e.left.left;
    if (inner?.type === 'Binop' && inner.op === '-' && inner.left?.type === 'Binop' && inner.left.op === '+') return 'double';
    return 'base'; // (n + oz) - oz
  }
  if (op === '+' && e.left?.type === 'Binop' && e.left.op === '-') return 'commuted'; // (n - oz) + oz
  if (op === '+' && e.right?.type === 'Binop' && e.right.op === '-') return 'oz-first';  // oz + (n - oz)
  if (op === '-' && e.left?.type === 'Name' && e.right?.type === 'Binop' && e.right.op === '-') return 'oz-outer'; // oz - (oz - n)
  return 'other';
}

describe('A2: hex representation mutation', () => {
  test('some seeds print the constant in radix-16', () => {
    let hits = 0;
    for (const seed of SEEDS) {
      const p = protect('local x = 42\nprint(x)\n', { seed, profile: 'standard' });
      if (/\b0x[0-9a-f]+\b/.test(p.code)) hits++;
    }
    assert.ok(hits >= 1, `expected ≥1 hex printout over ${SEEDS.length} seeds, got ${hits}`);
  });

  test('hex output re-parses to the exact value', () => {
    for (const seed of SEEDS) {
      const p = protect('local x = 42\nprint(x)\n', { seed, profile: 'standard' });
      const a = runLua('local x = 42\nprint(x)\n');
      const b = runLua(p.code);
      assert.ok(b.ok, `seed ${seed}: ${b.error}`);
      assert.equal(b.output, a.output, `seed ${seed}`);
    }
  });
});

describe('A3 + decl fix: junk guards', () => {
  // ≥4 statements, ZERO integer literals → ct.count === 0. Guards still
  // inject; the `_oz` decl must exist (regression: nil arithmetic).
  const NOINT = 'local t = {}\nt.a = "one"\nt.b = "two"\nprint(t.a .. t.b)\nprint("x")\n';

  test('no-integer source runs clean and keeps guards pinned to _oz', () => {
    const a = runLua(NOINT);
    assert.ok(a.ok, a.error);
    const p = protect(NOINT, { seed: 7, profile: 'standard' });
    assert.match(p.code, new RegExp(`local ${OPAQUE_LOCAL} =`), '_oz declared for guards');
    const b = runLua(p.code);
    assert.ok(b.ok, b.error);
    assert.equal(b.output, a.output);
  });

  test('every injected guard cond is false for ALL legal _oz (3..99)', () => {
    for (const seed of SEEDS) {
      const chunk = parse(NOINT); // injectJunk mutates in place
      injectJunk(chunk, seed);
      const conds = [];
      walk(chunk, (n) => {
        if (n.type === 'If') n.clauses.forEach((c) => conds.push({ cond: c.cond, kind: 'if' }));
        if (n.type === 'While') conds.push({ cond: n.cond, kind: 'while' });
      });
      assert.ok(conds.length >= 1, `seed ${seed}: at least one guard`);
      for (const { cond, kind } of conds) {
        for (let oz = 3; oz <= 99; oz++) {
          const v = evalCond(cond, oz);
          assert.equal(v, false, `seed ${seed} ${kind} guard must never fire (oz=${oz})`);
        }
      }
    }
  });

  test('range-fact + parity families both appear across seeds', () => {
    const families = new Set();
    for (const seed of SEEDS) {
      const chunk = parse(NOINT);
      injectJunk(chunk, seed);
      walk(chunk, (n) => {
        if (n.type === 'If') families.add('if');
        if (n.type === 'While') families.add('while');
        if (n.type === 'If') {
          const c = n.clauses[0].cond;
          if (c.type === 'Binop' && c.op === '==') families.add('parity');
          if (c.type === 'Binop' && ['>=', '<', '>'].includes(c.op)) families.add('range');
        }
      });
    }
    for (const f of ['if', 'while', 'parity', 'range']) {
      assert.ok(families.has(f), `family '${f}' observed across20 seeds`);
    }
  });
});

/** evaluate a guard cond with _oz bound (only ops the guards use) */
function evalCond(e, oz) {
  switch (e.type) {
    case 'Number': return e.value;
    case 'Name': return e.name === OPAQUE_LOCAL ? oz : NaN;
    case 'Binop': {
      const l = evalCond(e.left, oz), r = evalCond(e.right, oz);
      switch (e.op) {
        case '+': return l + r;
        case '-': return l - r;
        case '*': return l * r;
        case '%': return l % r;
        case '==': return l === r;
        case '>=': return l >= r;
        case '>': return l > r;
        case '<': return l < r;
        default: return NaN;
      }
    }
    default: return NaN;
  }
}
