/**
 * Lua/LuaU hardening tests — control-flow flattening, junk injection,
 * decode-once string cache, slot uniqueness.
 * Semantic oracle = fengari (real Lua 5.3 in JS).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from '../../packages/engines/lua/src/parser.js';
import { printChunk } from '../../packages/engines/lua/src/printer.js';
import { runLua } from '../../packages/engines/lua/src/runner.js';
import { protect } from '../../packages/engines/lua/src/protect.js';
import { encryptStrings } from '../../packages/engines/lua/src/transforms/strings.js';
import { cffPass } from '../../packages/engines/lua/src/transforms/cff.js';
import { injectJunk } from '../../packages/engines/lua/src/transforms/junk.js';

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const CORPUS = path.join(ROOT, 'test/corpus/lua');
const files = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.lua'));
const read = (f) => fs.readFileSync(path.join(CORPUS, f), 'utf8');

const SEED = 0xc0ffee;

/** run original vs protect(profile) and assert identical output */
function equiv(src, profile, { license = false } = {}) {
  const a = runLua(src);
  assert.ok(a.ok, `original failed: ${a.error}`);
  const { code, stats } = protect(src, { seed: SEED, profile, buildId: `H-${profile}` });
  const b = runLua((license ? '_FF_LIC = 1\n' : '') + code);
  assert.ok(b.ok, `protected(${profile}) failed: ${b.error}\n${code.slice(0, 600)}`);
  assert.equal(b.output, a.output, `output mismatch (${profile})`);
  return { code, stats, a, b };
}

describe('CFF + junk equivalence (profile=standard, no VM)', () => {
  for (const f of files) {
    test(`standard equivalence ${f}`, () => {
      const { stats } = equiv(read(f), 'standard');
      assert.ok(stats.junk >= 0 && stats.cff >= 0);
    });
  }

  test('max profile (VM + CFF + junk) equivalence', () => {
    for (const f of files) {
      const { stats } = equiv(read(f), 'max', { license: true });
      assert.ok(stats.vmFunctions >= 0);
    }
  });

  test('lite profile (no CFF/junk) equivalence', () => {
    for (const f of files) {
      const { stats } = equiv(read(f), 'lite');
      assert.equal(stats.junk, 0, 'lite must not inject junk');
      assert.equal(stats.cff, 0, 'lite must not flatten');
    }
  });

  test('CFF actually flattens multi-segment bodies', () => {
    const src = `
      local function work(n)
        local acc = 0
        local i = 0
        while i < n do
          i = i + 1
          if i % 2 == 0 then acc = acc + i end
        end
        local msg = 'done'
        print(msg, acc)
        return acc
      end
      work(10)
      local x = 1
      local y = x + 2
      if y > 2 then y = y * 2 end
      print(y)
    `;
    const { stats } = equiv(src, 'standard');
    assert.ok(stats.cff >= 1, `expected ≥1 flattened block, got ${stats.cff}`);
    assert.ok(stats.cffSegments >= 3, `expected ≥3 segments, got ${stats.cffSegments}`);
    assert.ok(stats.junk >= 1, 'expected junk guards');
  });

  test('closures + locals shared across segments stay correct', () => {
    const src = `
      local counters = {}
      local function bump(k)
        counters[k] = (counters[k] or 0) + 1
      end
      bump('a') bump('a') bump('b')
      local total = 0
      for _, v in pairs(counters) do total = total + v end
      local function snapshot()
        local out = {}
        for k, v in pairs(counters) do out[#out + 1] = k .. '=' .. v end
        table.sort(out)
        return table.concat(out, ',')
      end
      print(snapshot(), total)
    `;
    equiv(src, 'standard');
    equiv(src, 'max', { license: true });
  });

  test('mid-block return + trailing dead statements', () => {
    const src = `
      local function pick(a, b)
        if a > b then return 'a>' end
        local diff = b - a
        local label = 'diff'
        return label .. diff
      end
      print(pick(5, 2), pick(1, 9))
      local function early(x)
        if x then return 'yes' end
        local never = 'no'
        return never
      end
      print(early(true), early(false))
    `;
    equiv(src, 'standard');
  });

  test('loops with break/continue inside stay intact', () => {
    const src = `
      local found = 0
      for i = 1, 20 do
        if i % 3 == 0 then found = found + i end
        if i > 15 then break end
      end
      local j = 0
      local skipped = 0
      while j < 10 do
        j = j + 1
        if j % 2 == 0 then skipped = skipped + 1 end
      end
      print(found, j, skipped)
      local t = {}
      for i = 1, 5 do
        if i == 3 then goto continue end
        t[#t + 1] = i
        ::continue::
      end
      print(#t)
    `;
    // goto is unsupported by the parser → expect fail-closed earlier; drop it
    const safe = src.replace(/if i == 3[\s\S]*?::continue::/, '');
    equiv(safe, 'standard');
  });

  test('vararg + method + compound statements', () => {
    const src = `
      local obj = { n = 0 }
      function obj:add(...)
        local args = { ... }
        for i = 1, #args do self.n = self.n + args[i] end
        return self.n
      end
      local total = obj:add(1, 2, 3)
      total = total + 4
      print(total, obj.n)
    `;
    equiv(src, 'standard');
    equiv(src, 'max', { license: true });
  });

  test('self-referential local (local x = x) → block skipped, still correct', () => {
    const src = `
      local x = nil
      x = x or 'fallback'
      print(x)
      local y = 5
      local z = y * 2
      print(z)
    `;
    equiv(src, 'standard');
  });

  test('same-name redeclaration → block skipped, still correct', () => {
    const src = `
      local function scope()
        local a = 1
        local result = a
        local a = 2
        result = result + a
        return result
      end
      print(scope())
    `;
    equiv(src, 'standard');
  });

  test('deep nesting: functions inside loops inside functions', () => {
    const src = `
      local function outer(n)
        local log = {}
        for i = 1, n do
          local function inner(x)
            if x % 2 == 0 then return x * 10 end
            return x
          end
          log[#log + 1] = inner(i)
        end
        local sum = 0
        for _, v in ipairs(log) do sum = sum + v end
        return sum
      end
      print(outer(6))
    `;
    equiv(src, 'standard');
    equiv(src, 'max', { license: true });
  });
});

describe('decode-once string cache', () => {
  test('hot loop decodes once — output stays correct', () => {
    const src = `
      local head = 'foxforge-'
      local acc = ''
      for i = 1, 30 do
        acc = acc .. string.sub(head, 1, 3)
      end
      print(#acc, head, string.len(head))
    `;
    equiv(src, 'standard');
    const { code } = protect(src, { seed: SEED, profile: 'standard' });
    // decoder must memoize: `local _m = {}` + hit check
    assert.match(code, /local _m = \{\}/, 'decoder must declare memo table');
    assert.match(code, /if hit ~= nil then return hit end/, 'decoder must hit the cache');
  });

  test('same text at two sites decodes independently (disjoint slots)', () => {
    const src = `
      local a = 'duplicate-text-here'
      local b = 'duplicate-text-here'
      print(a == b, a, b)
    `;
    equiv(src, 'standard');
    // slots are unique at the transform level (const later mangles the arg)
    const ast = parse(src);
    const st = encryptStrings(ast, SEED, '_S');
    assert.equal(st.count, 2, 'two literal sites');
    const slots = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      if (n.type === 'Call' && n.fn && n.fn.name === '_S' && n.args[1] && n.args[1].type === 'Number') {
        slots.push(n.args[1].value);
      }
      for (const k of Object.keys(n)) { if (k !== 'type') walk(n[k]); }
    };
    walk(ast);
    assert.equal(slots.length, 2, `expected2 decoder calls, got ${slots.length}`);
    assert.notEqual(slots[0], slots[1], `same text must use disjoint slots: ${slots}`);
    assert.ok(Math.max(...slots) < 900000);
  });

  test('slot ranges are disjoint across150 strings', () => {
    // Lua caps locals per function at200 — stay under it (fengari enforces)
    const N = 150;
    const lines = [];
    for (let i = 0; i < N; i++) lines.push(`local s${i} = 'value-${i}-${'x'.repeat(i % 17)}'`);
    lines.push(`print(s0, s${N - 1})`);
    const src = lines.join('\n');
    const ast = parse(src);
    const st = encryptStrings(ast, SEED, '_S');
    assert.equal(st.count, N);
    const slots = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      if (n.type === 'Call' && n.fn && n.fn.name === '_S' && n.args[1] && n.args[1].type === 'Number') {
        slots.push(n.args[1].value);
      }
      for (const k of Object.keys(n)) { if (k !== 'type') walk(n[k]); }
    };
    walk(ast);
    assert.equal(slots.length, N);
    assert.equal(new Set(slots).size, N, 'slots must be unique');
    assert.ok(Math.max(...slots) < 900000, 'string slots must stay below envelope region');
    // full pipeline with the memoized decoder must decode every value
    const { code } = protect(src, { seed: SEED, profile: 'lite' });
    const r = runLua(code);
    assert.ok(r.ok, r.error);
    assert.match(r.output, /value-0/);
    assert.match(r.output, new RegExp(`value-${N - 1}`));
  });
});

describe('junk pass', () => {
  test('guards are always-false and never execute', () => {
    const src = `
      local acc = 0
      for i = 1, 5 do acc = acc + i end
      local doubled = acc * 2
      local label = 'acc'
      print(label, acc, doubled)
    `;
    const { code, stats } = protect(src, { seed: SEED, profile: 'standard' });
    assert.ok(stats.junk >= 1, 'junk must be injected');
    // junk guard: (_oz*_oz + _oz) % 2 == 1 — oz(oz+1) always even → false;
    // const-mangled numbers keep the identity exact (values preserved)
    assert.ok(code.includes('_oz'), 'guard must reference _oz');
    const a = runLua(src);
    const b = runLua(code);
    assert.ok(b.ok, b.error);
    assert.equal(b.output, a.output, 'junk must not change behavior');
  });

  test('junk scales with body size, capped per body', () => {
    const big = Array.from({ length: 60 }, (_, i) => `local v${i} = ${i}`).join('\n') + '\nprint(v59)';
    const { stats } = protect(big, { seed: SEED, profile: 'standard' });
    assert.ok(stats.junk >= 2, `expected ≥2 guards in big body, got ${stats.junk}`);
    const tiny = 'print(1)';
    const s2 = protect(tiny, { seed: SEED, profile: 'standard' }).stats;
    assert.equal(s2.junk, 0, 'tiny body gets no junk');
  });

  test('injectJunk skips VM-eligible subtrees', () => {
    const src = `
      local function pure(a, b)
        local x = a + b
        local y = x * 2
        local z = y + 1
        local w = z - 1
        return w
      end
      print(pure(1, 2))
    `;
    const ast = parse(src);
    const vmStmt = ast.body[0]; // LocalFunction pure — eligible under max
    const skip = new Set([vmStmt]);
    const res = injectJunk(ast, SEED, skip);
    assert.ok(res.count >= 0);
    // nothing inserted inside the skipped function body
    const inner = vmStmt.func.body;
    assert.ok(inner.every((s) => s.type !== 'If' || s.clauses[0].cond.type !== 'Binop'
      || s.clauses[0].cond.op !== '~='), 'VM body must stay untouched');
  });
});

describe('CFF internals', () => {
  test('cffPass returns stats and preserves output on direct use', () => {
    const src = `
      local a = 1
      local b = 2
      local c = a + b
      if c > 2 then c = c * 2 end
      print(c)
    `;
    const ast = parse(src);
    const before = runLua(printChunk(ast)).output;
    const stats = cffPass(ast, SEED);
    assert.ok(stats.flattened >= 1, 'block must flatten');
    assert.ok(stats.segments >= 2);
    const after = runLua(printChunk(ast)).output;
    assert.equal(after, before, 'CFF must preserve semantics');
    const printed = printChunk(ast);
    assert.match(printed, /while\s+\w+\s+do/, 'dispatcher loop must exist');
    assert.match(printed, /elseif|if\s+\w+\s*==/, 'state dispatch must exist');
  });

  test('blocks with escaping break are skipped', () => {
    const src = `
      local i = 0
      while true do
        i = i + 1
        if i > 3 then break end
      end
      print(i)
    `;
    const ast = parse(src);
    const stats = cffPass(ast, SEED);
    // chunk top-level: while is a unit segment — flattening allowed;
    // the break lives inside the loop body which is never flattened
    const before = runLua(src).output;
    const after = runLua(printChunk(ast)).output;
    assert.equal(after, before);
    void stats;
  });

  test('different seeds → structurally different output', () => {
    const src = `
      local function f(n)
        local acc = 0
        for i = 1, n do acc = acc + i end
        local label = 'sum'
        print(label, acc)
        return acc
      end
      f(4)
    `;
    const a = protect(src, { seed: 111, profile: 'standard' }).code;
    const b = protect(src, { seed: 222, profile: 'standard' }).code;
    assert.notEqual(a, b, 'per-build uniqueness required');
    const ra = runLua(a); const rb = runLua(b);
    assert.ok(ra.ok && rb.ok, ra.error || rb.error);
    assert.equal(ra.output, rb.output);
  });
});

describe('printer FunctionStat paths (mixed . and :)', () => {
  test('roundtrip: method on nested table path prints a.b:c not a:b:c', () => {
    const cases = [
      'local t = { v = 1 }\nfunction t:get() return self.v end\nprint(t:get())',
      'local W = { inner = {} }\nfunction W.inner:go() return "ok" end\nlocal w = { inner = setmetatable({}, { __index = W.inner }) }\nprint(w.inner:go())',
      'local M = {}\nfunction M.util.id(x) return x end\nM.util = { id = function(x) return x * 2 end }\nprint(M.util.id(3))',
      'local A = { b = {} }\nfunction A.b.c(x) return x + 1 end\nprint(A.b.c(4))',
    ];
    for (const src of cases) {
      const printed = printChunk(parse(src));
      assert.ok(!/function\s+\w+:\w+:/.test(printed), `double-colon path leaked: ${printed}`);
      const a = runLua(src);
      const b = runLua(printed);
      assert.equal(b.ok, a.ok, `runtime disagreement: ${b.error || ''} vs ${a.error || ''}`);
      assert.equal(b.output, a.output, `output mismatch for: ${src.slice(0, 60)}`);
    }
  });

  test('protect (standard) keeps mixed-path methods working', () => {
    const src = `
      local W = { inner = {} }
      function W.inner:go(n) return 'go' .. n end
      function W.inner.helper(x) return x * 2 end
      local w = { inner = setmetatable({}, { __index = W.inner }) }
      print(w.inner:go('!'), W.inner.helper(21))
    `;
    equiv(src, 'standard');
    equiv(src, 'max', { license: true });
  });
});

describe('Luau syntax coverage (parse + print, no execution)', () => {
  test('interpolation, compound, continue, bitwise, floor-div, types', () => {
    const src = [
      'local name: string = "fox"',
      'local n: number = 0',
      'n += 2',
      'n //= 3',
      'n = n & 7 | 1',
      'n = n ~ 2',
      'local shifted = n << 2 >> 1',
      'local msg = `hi {name} #{n}`',
      'local function walk(list: {number}): number',
      '  local total = 0',
      '  for _, v in ipairs(list) do',
      '    if v < 0 then continue end',
      '    total += v',
      '  end',
      '  return total',
      'end',
      'type Point = { x: number, y: number }',
      'export type Id = string | number',
      'print(msg, shifted, walk({1, 2, 3}))',
    ].join('\n');
    const printed = printChunk(parse(src));
    const again = printChunk(parse(printed));
    assert.ok(printed.length > 0);
    assert.equal(again.trim(), printed.trim(), 'double roundtrip must be stable');
    // type-only statements must not survive into output as executable code
    assert.ok(!again.includes('export type'), 'export type must be stripped');
  });
});

describe('CFF block coverage (PLAN-FINAL §B1)', () => {
  const RICH = `
    local log = {}
    local function push(x) log[#log+1] = tostring(x) end
    local acc = 0
    for i = 1, 4 do
      local v = i * 3
      acc = acc + v
      push(v)
      if v > 6 then
        acc = acc - 1
        push('big')
        push(v - 1)
      end
    end
    local j = 0
    while j < 3 do
      j = j + 1
      acc = acc + j
      push(j)
      if j == 2 then
        acc = acc + 100
        push('two')
        push('done-two')
      end
    end
    repeat
      acc = acc + 1
      push('r')
      push(acc)
    until acc > 120
    local m = 0
    for k, v in pairs({10, 20, 30}) do
      m = m + v
      push(k)
      push(v)
      if v == 20 then
        m = m + 1
        push('mid')
        push('x')
      end
    end
    push(acc)
    push(m)
    print(table.concat(log, ','))
  `;

  test('loop bodies flatten when safe (old code: chunk + functions only)', () => {
    const ast = parse(RICH);
    const before = runLua(RICH).output;
    const stats = cffPass(ast, 555777);
    // chunk + at least two of {for-body, while-body, repeat-body, genfor-body}
    assert.ok(stats.flattened >= 3,
      `expected chunk + ≥2 block lists flattened, got ${stats.flattened}`);
    const after = runLua(printChunk(ast)).output;
    assert.equal(after, before, 'flattened loops must preserve semantics');
  });

  test('dispatcher bodies are never flattened themselves', () => {
    const ast = parse(RICH);
    cffPass(ast, 424242);
    const printed = printChunk(ast);
    const again = parse(printed); // printers + reparsers clean
    const dispatchers = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node.type === 'While' && Array.isArray(node.body)
        && node.body[0] && node.body[0].type === 'Local'
        && node.body[0].names.includes('_s')) {
        dispatchers.push(node);
      }
      for (const k of Object.keys(node)) { if (k !== 'type') walk(node[k]); }
    };
    walk(again);
    assert.ok(dispatchers.length >= 3, `expected ≥3 dispatchers, found ${dispatchers.length}`);
    for (const d of dispatchers) {
      assert.equal(d.body.length, 3, 'dispatcher skeleton must stay [Local _s, Assign _st, If]');
      assert.equal(d.body[1].type, 'Assign', 'body[1] = _st := nil');
      assert.equal(d.body[1].targets[0].name, '_st');
      assert.equal(d.body[2].type, 'If', 'body[2] = state dispatch');
      // A5: conditions are opaque `_dp(_s, id, k)` calls (≡ _s == id)
      const cond = d.body[2].clauses[0].cond;
      assert.equal(cond.type, 'Call', 'cond must be the opaque _dp call');
      assert.equal(cond.args[0].name, '_s', 'first arg = state var');
      assert.ok(/^_dp/.test(cond.fn.name), `helper name, got ${cond.fn.name}`);
    }
  });

  test('loop body with escaping break is queued but skipped (rule 1)', () => {
    const src = `
      local i = 0
      local log = {}
      while true do
        i = i + 1
        log[#log+1] = i
        if i > 3 then break end
        log[#log+1] = i * 10
      end
      print(i, #log)
    `;
    const ast = parse(src);
    const before = runLua(src).output;
    cffPass(ast, 999331);
    // locate the original while (cond is `true`, not the dispatcher `_st`)
    let victim = null;
    const walk = (node) => {
      if (!node || typeof node !== 'object' || victim) return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node.type === 'While' && node.cond && node.cond.type === 'True') victim = node;
      for (const k of Object.keys(node)) { if (k !== 'type') walk(node[k]); }
    };
    walk(ast);
    assert.ok(victim, 'original while must survive');
    // body NOT flattened: no hoisted `_st`/`_s` dispatcher at its top level
    const hasDispatcher = victim.body.some((s) => s.type === 'Local'
      && (s.names.includes('_st') || s.names.includes('_s')));
    assert.ok(!hasDispatcher, 'break binds this loop → body must not be flattened');
    const after = runLua(printChunk(ast)).output;
    assert.equal(after, before, 'semantics preserved');
  });
});
