/**
 * Control-flow flattening (CFF) — anti-deobfuscation pass.
 *
 * Turns a straight-line statement list into a randomized-state dispatcher:
 *
 *   local a, b            -- hoisted declarations (nil-init)
 *   local _st = <id0>
 *   while _st do
 *     local _s = _st
 *     _st = nil
 *     if _s == <idC> then      -- elseif chain in SHUFFLED display order
 *       ...segment C...
 *       _st = <idNext>         -- explicit fallthrough (execution order)
 *     elseif _s == <idA> then
 *       ...
 *     end
 *   end
 *
 * Safety rules (correctness first — skip the block when unsure):
 *  1. NO break/continue that binds OUTSIDE the block (loop bodies are never
 *     flattened; a jump escaping the dispatcher would break the dispatcher
 *     instead of the original loop).
 *  2. NO references to a local BEFORE its declaration in the same block
 *     (`local x = x`, use-before-decl, closures created before decl) —
 *     hoisting would change which variable the reference binds to.
 *  3. NO redeclaration of the same local name within the block.
 *  4. VM-eligible function bodies are skipped (they go to the VM compiler).
 *  5. Fewer than 2 segments → nothing to flatten.
 *
 * Applied to: chunk top-level + every function body (recursively).
 * Runs AFTER rename (generated `_st`/`_s`/`_dp…` are fresh, collision-free
 * vs rename's naming styles) and AFTER const (fresh state ids stay raw).
 * Dispatcher conditions are wrapped in an opaque helper:
 *   _dp(_s, id, k)  ≡  _s == id   because (k*k+k)%2==0 for every integer k
 * (number-theory opaque predicate — hides the `_s == <id>` fingerprint).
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

/* ── safety scan 1: jumps escaping the block ── */
function hasUnsafeJump(body) {
  let found = false;
  const walk = (stmts, inLoop) => {
    for (const s of stmts) {
      if (found) return;
      switch (s.type) {
        case 'Break':
        case 'Continue':
          if (!inLoop) { found = true; return; }
          break;
        case 'While': case 'Repeat': case 'NumFor': case 'GenFor':
          walk(s.body, true); break;
        case 'Do': walk(s.body, inLoop); break;
        case 'If':
          s.clauses.forEach((c) => walk(c.body, inLoop));
          if (s.elseBody) walk(s.elseBody, inLoop);
          break;
        case 'FunctionStat':
        case 'LocalFunction':
          break; // own scope — jumps inside bind nothing of ours
        default:
          break;
      }
    }
  };
  walk(body, false);
  return found;
}

/* ── safety scan 2: references that hoisting would rebind ── */
function hasEarlyRef(body) {
  // declaration index per name (first declaration; redecl handled separately)
  const declIdx = new Map();
  body.forEach((s, i) => {
    if (s.type === 'Local') s.names.forEach((n) => { if (!declIdx.has(n)) declIdx.set(n, i); });
    else if (s.type === 'LocalFunction') { if (!declIdx.has(s.name)) declIdx.set(s.name, i); }
  });
  if (declIdx.size === 0) return false;

  let unsafe = false;
  const check = (name, idx) => {
    const di = declIdx.get(name);
    if (di !== undefined && idx < di) unsafe = true;
  };
  const visitExpr = (e, idx) => {
    if (!e || unsafe) return;
    switch (e.type) {
      case 'Name': check(e.name, idx); break;
      case 'Paren': visitExpr(e.expr, idx); break;
      case 'Index': visitExpr(e.obj, idx); visitExpr(e.key, idx); break;
      case 'Call': visitExpr(e.fn, idx); e.args.forEach((a) => visitExpr(a, idx)); break;
      case 'MethodCall': visitExpr(e.obj, idx); e.args.forEach((a) => visitExpr(a, idx)); break;
      case 'Function': visitList(e.body, idx); break;
      case 'Table':
        e.array.forEach((a) => visitExpr(a, idx));
        e.hash.forEach((h) => { visitExpr(h.key, idx); visitExpr(h.value, idx); });
        break;
      case 'Binop': visitExpr(e.left, idx); visitExpr(e.right, idx); break;
      case 'Unop': visitExpr(e.operand, idx); break;
      default: break;
    }
  };
  const visitList = (stmts, idx) => {
    for (const s of stmts) {
      if (unsafe) return;
      visitStat(s, idx);
    }
  };
  const visitStat = (s, idx) => {
    if (unsafe) return;
    switch (s.type) {
      case 'Local':
        // own-RHS reference to own name: `local x = x` — hoisting rebinds it
        s.names.forEach((n) => {
          s.exprs.forEach((e) => {
            const scan = (node) => {
              if (!node || unsafe) return;
              if (Array.isArray(node)) return node.forEach(scan);
              if (typeof node !== 'object') return;
              if (node.type === 'Name' && node.name === n && declIdx.get(n) === idx) unsafe = true;
              for (const k of Object.keys(node)) { if (k !== 'type') scan(node[k]); }
            };
            scan(e);
          });
        });
        s.exprs.forEach((e) => visitExpr(e, idx));
        s.names.forEach((n) => check(n, idx)); // decl itself vs earlier refs? (name occurrences in decl handled above)
        break;
      case 'Assign':
        s.exprs.forEach((e) => visitExpr(e, idx));
        s.targets.forEach((t) => visitExpr(t, idx));
        break;
      case 'Compound':
        visitExpr(s.target, idx); visitExpr(s.value, idx); break;
      case 'ExprStat': visitExpr(s.expr, idx); break;
      case 'Do': visitList(s.body, idx); break;
      case 'While': visitExpr(s.cond, idx); visitList(s.body, idx); break;
      case 'Repeat': visitList(s.body, idx); visitExpr(s.cond, idx); break;
      case 'NumFor': visitExpr(s.start, idx); visitExpr(s.stop, idx); if (s.step) visitExpr(s.step, idx); visitList(s.body, idx); break;
      case 'GenFor': s.exprs.forEach((e) => visitExpr(e, idx)); visitList(s.body, idx); break;
      case 'If':
        s.clauses.forEach((c) => { visitExpr(c.cond, idx); visitList(c.body, idx); });
        if (s.elseBody) visitList(s.elseBody, idx);
        break;
      case 'FunctionStat':
        if (s.path && s.path.length && typeof s.path[0] === 'string') check(s.path[0], idx);
        visitList(s.func.body, idx);
        break;
      case 'LocalFunction':
        check(s.name, idx); // refs strictly before decl are unsafe; own-body recursion OK
        visitList(s.func.body, idx);
        break;
      case 'Return': s.exprs.forEach((e) => visitExpr(e, idx)); break;
      default: break;
    }
  };
  body.forEach((s, i) => { if (!unsafe) visitStat(s, i); });
  return unsafe;
}

/* ── safety scan 3: same-name redeclaration within the block ── */
function hasRedeclaration(body) {
  const seen = new Set();
  for (const s of body) {
    if (s.type === 'Local') {
      for (const n of s.names) { if (seen.has(n)) return true; seen.add(n); }
    } else if (s.type === 'LocalFunction') {
      if (seen.has(s.name)) return true;
      seen.add(s.name);
    }
  }
  return false;
}

const isSimple = (s) => s.type === 'Assign' || s.type === 'Compound' || s.type === 'ExprStat';

/**
 * Flatten one statement list in place. Returns true when applied.
 * @param {Array} body statement list (mutated)
 * @param {function} rand seeded RNG
 * @param {object} stats accumulator {flattened, skipped, segments}
 * @param {Set} vmBodies fn.body arrays owned by the VM compiler (skip)
 * @param {Set} [seen] BFS visited set — the generated dispatcher body is
 *   marked so a later walk can never queue it for flattening (flattening
 *   a dispatcher would corrupt the state machine)
 * @param {string} dpName opaque predicate helper (declared once at chunk top)
 * @param {number} opaqueK small integer filler — (k*k+k)%2==0 always true
 */
function flattenBlock(body, rand, stats, vmBodies, seen, dpName, opaqueK) {
  if (vmBodies.has(body)) { stats.skipped++; return false; }
  if (body.length < 3) { stats.skipped++; return false; }
  if (hasUnsafeJump(body)) { stats.skipped++; return false; }
  if (hasEarlyRef(body)) { stats.skipped++; return false; }
  if (hasRedeclaration(body)) { stats.skipped++; return false; }

  /* 1. hoist locals → pre-declared nil vars; bodies become assignments */
  const hoist = [];
  const converted = [];
  for (const s of body) {
    if (s.type === 'Local') {
      if (!s.names.length) continue;
      hoist.push(...s.names);
      if (s.exprs.length) {
        converted.push({
          type: 'Assign',
          targets: s.names.map((n) => ({ type: 'Name', name: n })),
          exprs: s.exprs,
          line: s.line,
        });
      }
      // `local x` (no init): hoisted decl already nils it — drop the stmt
    } else if (s.type === 'LocalFunction') {
      hoist.push(s.name);
      converted.push({
        type: 'Assign',
        targets: [{ type: 'Name', name: s.name }],
        exprs: [s.func],
        line: s.line,
      });
    } else {
      converted.push(s);
    }
  }

  /* 2. segment: runs of simple statements + each control statement alone */
  const segs = [];
  let run = [];
  const flush = () => { if (run.length) { segs.push(run); run = []; } };
  for (const s of converted) {
    if (isSimple(s)) run.push(s);
    else { flush(); segs.push([s]); }
  }
  flush();
  if (segs.length < 2) { stats.skipped++; return false; }

  /* 3. distinct state ids */
  const ids = [];
  const used = new Set();
  for (let i = 0; i < segs.length; i++) {
    let id;
    do { id = 1 + Math.floor(rand() * 999983); } while (used.has(id));
    used.add(id);
    ids.push(id);
  }

  /* 4. shuffled display order; fallthrough follows EXECUTION order */
  const order = segs.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const clauses = [];
  stats._opaque = true; // chunk-top `_dp` helper must be declared
  for (const idx of order) {
    const stmts = [...segs[idx]];
    const last = segs[idx][segs[idx].length - 1];
    if (idx < segs.length - 1 && last.type !== 'Return') {
      stmts.push({
        type: 'Assign',
        targets: [{ type: 'Name', name: '_st' }],
        exprs: [{ type: 'Number', value: ids[idx + 1] }],
      });
    }
    clauses.push({
      cond: {
        type: 'Call',
        fn: { type: 'Name', name: dpName },
        args: [
          { type: 'Name', name: '_s' },
          { type: 'Number', value: ids[idx] },
          { type: 'Number', value: opaqueK },
        ],
      },
      body: stmts,
    });
  }

  /* 5. assemble: hoist decls + dispatcher, splice in place */
  const out = [];
  if (hoist.length) {
    out.push({ type: 'Local', names: hoist, exprs: hoist.map(() => ({ type: 'Nil' })) });
  }
  out.push({ type: 'Local', names: ['_st'], exprs: [{ type: 'Number', value: ids[0] }] });
  const dispatcher = {
    type: 'While',
    cond: { type: 'Name', name: '_st' },
    body: [
      { type: 'Local', names: ['_s'], exprs: [{ type: 'Name', name: '_st' }] },
      { type: 'Assign', targets: [{ type: 'Name', name: '_st' }], exprs: [{ type: 'Nil' }] },
      { type: 'If', clauses, elseBody: null },
    ],
  };
  out.push(dispatcher);
  if (seen) seen.add(dispatcher.body); // never flatten a dispatcher itself
  body.splice(0, body.length, ...out);

  stats.flattened++;
  stats.segments += segs.length;
  return true;
}

/** collect every Function node's body under a statement list */
function collectFunctionBodies(stmts, out) {
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.type === 'Function') out.push(node.body);
    for (const k of Object.keys(node)) { if (k !== 'type') walk(node[k]); }
  };
  walk(stmts);
}

/**
 * Collect the DIRECT child statement lists of this list (one level — BFS in
 * cffPass handles depth): loop bodies, Do bodies, If clause/else bodies.
 * Called BEFORE flattenBlock mutates the list, so the dispatcher's own body
 * (created by a previous flatten of an ancestor) is never observed here —
 * flattenBlock additionally marks its dispatcher body as seen (defense in
 * depth: flattening a dispatcher would rewrite the state machine).
 */
function collectBlockLists(stmts, out) {
  const walkList = (list) => {
    for (const s of list) {
      switch (s.type) {
        case 'While': case 'Repeat': case 'NumFor': case 'GenFor':
        case 'Do':
          out.push(s.body);
          break;
        case 'If':
          s.clauses.forEach((c) => out.push(c.body));
          if (s.elseBody) out.push(s.elseBody);
          break;
        default:
          break;
      }
    }
  };
  walkList(stmts);
}

/**
 * CFF pass over the whole chunk: chunk top-level + every block statement
 * list (function/loop/Do/If bodies — BFS, PLAN-FINAL §B1).
 * @param {object} chunk parsed chunk (mutated in place)
 * @param {number} seed
 * @param {Set} [vmBodies] fn.body arrays owned by the VM compiler
 * @returns {{flattened:number, skipped:number, segments:number}}
 */
export function cffPass(chunk, seed, vmBodies = new Set()) {
  const rand = mulberry32((seed ^ 0xc1ffee) >>> 0);
  const stats = { flattened: 0, skipped: 0, segments: 0 };
  // opaque predicate helper: `_dp` prefix is outside all rename styles
  // (`_v…`/`__…`/`_l…`) and the `_s<hex>` decoder namespace — collision-free.
  const dpName = '_dp' + ((seed ^ 0x5ee7) >>> 0).toString(36);
  const opaqueK = 1 + ((seed ^ 0x2b1d) % 998);
  const queue = [chunk.body];
  const seen = new Set();
  while (queue.length) {
    const body = queue.shift();
    if (!body || seen.has(body)) continue;
    seen.add(body);
    // collect children from the PRISTINE tree BEFORE flattenBlock replaces
    // the list contents with the dispatcher (dispatchers are then added to
    // `seen` inside flattenBlock — they must never be flattened themselves)
    const fnBodies = [];
    collectFunctionBodies(body, fnBodies);
    const blockLists = [];
    collectBlockLists(body, blockLists);
    flattenBlock(body, rand, stats, vmBodies, seen, dpName, opaqueK);
    for (const child of [...fnBodies, ...blockLists]) {
      if (!seen.has(child)) queue.push(child);
    }
  }
  // at least one dispatcher references `_dp` → declare it at chunk top
  // (unshift executes before ANY dispatcher, including a flattened chunk top)
  if (stats._opaque) {
    delete stats._opaque;
    chunk.body.unshift({
      type: 'Local',
      names: [dpName],
      exprs: [{
        type: 'Function',
        params: [
          { type: 'Name', name: 'a' },
          { type: 'Name', name: 'b' },
          { type: 'Name', name: 'k' },
        ],
        body: [{
          type: 'Return',
          exprs: [{
            type: 'Binop', op: 'and',
            left: {
              type: 'Binop', op: '==',
              left: { type: 'Name', name: 'a' },
              right: { type: 'Name', name: 'b' },
            },
            right: {
              type: 'Binop', op: '==',
              left: {
                type: 'Binop', op: '%',
                left: {
                  type: 'Binop', op: '+',
                  left: { type: 'Binop', op: '*', left: { type: 'Name', name: 'k' }, right: { type: 'Name', name: 'k' } },
                  right: { type: 'Name', name: 'k' },
                },
                right: { type: 'Number', value: 2 },
              },
              right: { type: 'Number', value: 0 },
            },
          }],
        }],
      }],
    });
  }
  return stats;
}
