/**
 * Scope-aware local renaming (seeded per build).
 * - renames locals/params/upvalue-captures consistently
 * - never touches globals, table fields, method names, string keys
 * - structurally unique per seed (anti-fingerprint rule §3.2)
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

const LUA_BUILTINS = new Set([
  'assert', 'collectgarbage', 'dofile', 'error', 'getmetatable', 'ipairs',
  'loadfile', 'load', 'next', 'pairs', 'pcall', 'print', 'rawequal', 'rawget',
  'rawset', 'require', 'select', 'setmetatable', 'tonumber', 'tostring',
  'type', 'xpcall', '_G', '_VERSION', 'coroutine', 'debug', 'io', 'math',
  'os', 'package', 'string', 'table', 'utf8', 'bit32', 'bit', 'newproxy',
  'warn', // luau
]);

export function renameLocals(chunk, seed) {
  const rand = mulberry32(seed);
  const adjectives = ['v', 'k', 'm', 'z', 'q', 'w', 'r', 'n', 'f', 'x'];
  let counter = 0;
  const newName = () => {
    // per-seed naming scheme (anti-fingerprint): mixed shapes
    const style = Math.floor(rand() * 3);
    counter++;
    const id = Math.floor(rand() * 0xffff).toString(36);
    if (style === 0) return `_${adjectives[Math.floor(rand() * adjectives.length)]}${id}`;
    if (style === 1) return `__${counter.toString(36)}${id}`;
    return `_l${id}${counter.toString(36)}`;
  };

  // scope chain: array of Map(name → newName)
  const chain = [new Map()];
  let renamed = 0;

  const lookup = (name) => {
    for (let i = chain.length - 1; i >= 0; i--) {
      const m = chain[i].get(name);
      if (m !== undefined) return m;
    }
    return null; // global
  };
  const declare = (name) => {
    const nn = newName();
    chain[chain.length - 1].set(name, nn);
    renamed++;
    return nn;
  };
  const declareParams = (params, isMethod = false) => {
    for (const p of params) {
      if (p.type !== 'Name') continue;
      if (isMethod && p.name === 'self') {
        chain[chain.length - 1].set('self', 'self'); // keep `self` (printer uses `:` form)
        continue;
      }
      p.name = declare(p.name);
    }
  };

  function rewriteName(node) {
    // node = {type:'Name'} used as reference or assignment target
    const mapped = lookup(node.name);
    if (mapped) node.name = mapped;
    // globals untouched
  }

  function walkExpr(e) {
    if (!e) return;
    switch (e.type) {
      case 'Name': rewriteName(e); break;
      case 'Index': walkExpr(e.obj); walkExpr(e.key); break; // key may be expr
      case 'Call': walkExpr(e.fn); e.args.forEach(walkExpr); break;
      case 'MethodCall': walkExpr(e.obj); e.args.forEach(walkExpr); break;
      case 'Function': {
        chain.push(new Map());
        declareParams(e.params);
        walkBlock(e.body);
        chain.pop();
        break;
      }
      case 'Table':
        e.array.forEach(walkExpr);
        e.hash.forEach((h) => { walkExpr(h.key); walkExpr(h.value); });
        break;
      case 'Binop': walkExpr(e.left); walkExpr(e.right); break;
      case 'Unop': walkExpr(e.operand); break;
      case 'Paren': walkExpr(e.expr); break;
      case 'Nil': case 'True': case 'False': case 'Number': case 'String': case 'Vararg':
        break;
      default: throw new Error(`rename: unknown expr ${e.type}`);
    }
  }

  function walkStat(s) {
    switch (s.type) {
      case 'Local':
        // RHS first (outer scope), then declare
        s.exprs.forEach(walkExpr);
        s.names = s.names.map((n) => declare(n));
        break;
      case 'Assign':
        s.exprs.forEach(walkExpr);
        s.targets.forEach((t) => {
          if (t.type === 'Name') rewriteName(t);
          else walkExpr(t); // Index: walk obj/key as refs
        });
        break;
      case 'Compound':
        walkExpr(s.value);
        if (s.target.type === 'Name') rewriteName(s.target);
        else walkExpr(s.target);
        break;
      case 'ExprStat': walkExpr(s.expr); break;
      case 'Do':
        chain.push(new Map()); walkBlock(s.body); chain.pop(); break;
      case 'While':
        walkExpr(s.cond);
        chain.push(new Map()); walkBlock(s.body); chain.pop(); break;
      case 'Repeat':
        chain.push(new Map()); walkBlock(s.body);
        // cond sees loop locals
        walkExpr(s.cond);
        chain.pop(); break;
      case 'NumFor':
        walkExpr(s.start); walkExpr(s.stop); if (s.step) walkExpr(s.step);
        chain.push(new Map());
        s.var = declare(s.var);
        walkBlock(s.body);
        chain.pop(); break;
      case 'GenFor':
        s.exprs.forEach(walkExpr);
        chain.push(new Map());
        s.names = s.names.map((n) => declare(n));
        walkBlock(s.body);
        chain.pop(); break;
      case 'If':
        s.clauses.forEach((cl, i) => {
          walkExpr(cl.cond);
          chain.push(new Map());
          walkBlock(cl.body);
          chain.pop();
          if (i < s.clauses.length - 1 || s.elseBody) {
            // else body own scope handled below
          }
        });
        if (s.elseBody) { chain.push(new Map()); walkBlock(s.elseBody); chain.pop(); }
        break;
      case 'FunctionStat': {
        // name path: a.b.c — first element may be local
        const head = s.path[0];
        const mapped = lookup(head);
        if (mapped) s.path[0] = mapped;
        chain.push(new Map());
        declareParams(s.func.params, s.isMethod);
        walkBlock(s.func.body);
        chain.pop();
        break;
      }
      case 'LocalFunction':
        s.name = declare(s.name); // declared before body (recursive)
        chain.push(new Map());
        declareParams(s.func.params);
        walkBlock(s.func.body);
        chain.pop();
        break;
      case 'Return': s.exprs.forEach(walkExpr); break;
      case 'Break': case 'Continue': break;
      default: throw new Error(`rename: unknown stat ${s.type}`);
    }
  }

  function walkBlock(body) { body.forEach(walkStat); }

  walkBlock(chunk.body);
  return { chunk, renamed };
}

/** Names that must NOT be renamed (used by other transforms) */
export function collectGlobals(chunk) {
  const globals = new Set();
  const chain = [new Set()];
  const isLocal = (n) => chain.some((s) => s.has(n));
  function walkExpr(e) {
    if (!e) return;
    switch (e.type) {
      case 'Name': if (!isLocal(e.name)) globals.add(e.name); break;
      case 'Index': walkExpr(e.obj); if (e.key.type !== 'String') walkExpr(e.key); break;
      case 'Call': walkExpr(e.fn); e.args.forEach(walkExpr); break;
      case 'MethodCall': walkExpr(e.obj); e.args.forEach(walkExpr); break;
      case 'Function': chain.push(new Set(e.params.filter((p) => p.type === 'Name').map((p) => p.name))); e.body.forEach(walkStat); chain.pop(); break;
      case 'Table': e.array.forEach(walkExpr); e.hash.forEach((h) => { walkExpr(h.key); walkExpr(h.value); }); break;
      case 'Binop': walkExpr(e.left); walkExpr(e.right); break;
      case 'Unop': walkExpr(e.operand); break;
      case 'Paren': walkExpr(e.expr); break;
      default: break;
    }
  }
  function walkStat(s) {
    switch (s.type) {
      case 'Local': s.exprs.forEach(walkExpr); s.names.forEach((n) => chain[chain.length - 1].add(n)); break;
      case 'Assign': s.exprs.forEach(walkExpr); s.targets.forEach(walkExpr); break;
      case 'Compound': walkExpr(s.value); walkExpr(s.target); break;
      case 'ExprStat': walkExpr(s.expr); break;
      case 'Do': chain.push(new Set()); s.body.forEach(walkStat); chain.pop(); break;
      case 'While': walkExpr(s.cond); chain.push(new Set()); s.body.forEach(walkStat); chain.pop(); break;
      case 'Repeat': chain.push(new Set()); s.body.forEach(walkStat); walkExpr(s.cond); chain.pop(); break;
      case 'NumFor': walkExpr(s.start); walkExpr(s.stop); if (s.step) walkExpr(s.step); chain.push(new Set([s.var])); s.body.forEach(walkStat); chain.pop(); break;
      case 'GenFor': s.exprs.forEach(walkExpr); chain.push(new Set(s.names)); s.body.forEach(walkStat); chain.pop(); break;
      case 'If': s.clauses.forEach((cl) => { walkExpr(cl.cond); chain.push(new Set()); cl.body.forEach(walkStat); chain.pop(); }); if (s.elseBody) { chain.push(new Set()); s.elseBody.forEach(walkStat); chain.pop(); } break;
      case 'FunctionStat': chain.push(new Set(s.func.params.filter((p) => p.type === 'Name').map((p) => p.name))); s.func.body.forEach(walkStat); chain.pop(); break;
      case 'LocalFunction': chain[chain.length - 1].add(s.name); chain.push(new Set(s.func.params.filter((p) => p.type === 'Name').map((p) => p.name))); s.func.body.forEach(walkStat); chain.pop(); break;
      case 'Return': s.exprs.forEach(walkExpr); break;
      default: break;
    }
  }
  chunk.body.forEach(walkStat);
  return globals;
}
