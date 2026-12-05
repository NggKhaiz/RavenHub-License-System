/**
 * Build worker thread (PERSISTENT) — runs engine protect OFF the main event
 * loop so the build queue can never stall validate/health (budget §2.3).
 *
 * The worker stays alive after jobs: engine modules (terser/bytenode/…) stay
 * in the isolate's import cache, so a warm build only runs protect (~10-50ms)
 * instead of re-loading engines every time (~330ms CPU — that spike caused
 * validate p95 violations under contention). Jobs are serialized on one chain
 * (single-threaded anyway); main thread multiplexes via {id} correlation.
 * No DB access here (main thread owns state).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parentPort } from 'node:worker_threads';

if (!parentPort) throw new Error('buildworker must run as a worker thread');

function reply(payload) {
  parentPort.postMessage(payload);
}

async function loadEngines() {
  await Promise.all([
    import('../../../packages/engines/lua/src/protect.js'),
    import('../../../packages/engines/node/src/index.js'),
    import('../../../packages/engines/go/src/index.js'),
    import('../../../packages/engines/rust/src/index.js'),
  ]);
}

async function runJob(job) {
  const { id, lang, srcPath, outDir, licenseConfig } = job;

  if (job.warmup) {
    await loadEngines();
    return reply({ id, ok: true, warmup: true });
  }

  try {
    const src = fs.readFileSync(srcPath, 'utf8');
    fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });

    if (lang === 'lua') {
      const { protect } = await import('../../../packages/engines/lua/src/protect.js');
      const seed = (Date.now() ^ crypto.randomInt(1, 0x7fffffff)) >>> 0;
      const r = protect(src, { seed, buildId: path.basename(srcPath, '.src'), profile: 'max' });
      const artifact = path.join(outDir, `${path.basename(srcPath, '.src')}.lua`);
      fs.writeFileSync(artifact, r.code, { mode: 0o600 });
      return reply({ id, ok: true, artifact });
    }

    if (lang === 'js') {
      const { protect } = await import('../../../packages/engines/node/src/index.js');
      const entry = path.join(outDir, 'entry.js');
      fs.writeFileSync(entry, src, { mode: 0o600 });
      const r = await protect({ entry, out: path.join(outDir, 'dist'), profile: 'standard', licenseConfig });
      return reply({ id, ok: true, artifact: r.out });
    }

    if (lang === 'go') {
      const go = await import('../../../packages/engines/go/src/index.js');
      if (!go.hasGo()) return reply({ id, ok: false, code: 'TOOLCHAIN_MISSING', message: 'go toolchain not found' });
      const entry = path.join(outDir, 'main.go');
      fs.writeFileSync(entry, src, { mode: 0o600 });
      const r = await go.protect({ entry, out: path.join(outDir, 'dist'), profile: 'standard', licenseConfig });
      return reply({ id, ok: true, artifact: r.out });
    }

    if (lang === 'rust') {
      const rs = await import('../../../packages/engines/rust/src/index.js');
      if (!rs.hasCargo()) return reply({ id, ok: false, code: 'TOOLCHAIN_MISSING', message: 'cargo toolchain not found' });
      const entry = path.join(outDir, 'main.rs');
      fs.writeFileSync(entry, src, { mode: 0o600 });
      const r = await rs.protect({ entry, out: path.join(outDir, 'dist'), profile: 'standard', licenseConfig });
      return reply({ id, ok: true, artifact: r.out });
    }

    reply({ id, ok: false, code: 'INVALID_FORMAT', message: 'unsupported lang' });
  } catch (e) {
    reply({ id, ok: false, code: String(e?.code || 'BUILD_FAILED').slice(0, 64), message: String(e?.message || e).slice(0, 500) });
  }
}

// serialize jobs — one engine operation at a time in this isolate
let chain = Promise.resolve();
parentPort.on('message', (job) => {
  chain = chain.then(() => runJob(job)).catch(() => { /* never break the chain */ });
});
