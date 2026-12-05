#!/usr/bin/env node
/** engined.mjs — engine subprocess for the Go build queue.
 *
 * Extracted from server/src/services/buildworker.js (Node worker-thread
 * parity): reads one JSON job on stdin, runs the engine in-process, prints
 * a single marked result line on stdout:
 *
 *   __FF_RESULT__{"ok":true,"artifact":"/abs/path"}
 *   __FF_RESULT__{"ok":false,"code":"TOOLCHAIN_MISSING","message":"..."}
 *
 * The marker keeps engine stdout noise out of the protocol. Exit code is 0
 * whenever the marker was written (Go parses it); exit1 only on a crash
 * before the marker (Go maps that to BUILD_FAILED).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ENGINE = (p) => path.join(ROOT, 'packages/engines', p);

function reply(obj) {
  process.stdout.write('\n__FF_RESULT__' + JSON.stringify(obj) + '\n');
  process.exit(0);
}
function fail(code, message) {
  reply({ ok: false, code: String(code).slice(0, 64), message: String(message || '').slice(0, 500) });
}

async function readJob() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) throw new Error('empty job payload');
  return JSON.parse(raw);
}

async function run() {
  const job = await readJob(); // {lang, srcPath, outDir, licenseConfig, buildId}
  const { lang, srcPath, outDir, licenseConfig, buildId } = job;
  const src = fs.readFileSync(srcPath, 'utf8');
  if (src.length === 0) fail('INVALID_FORMAT', 'empty source');
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });

  if (lang === 'lua') {
    const { protect } = await import(ENGINE('lua/src/protect.js'));
    const seed = (Date.now() ^ crypto.randomInt(1, 0x7fffffff)) >>> 0;
    const r = protect(src, { seed, buildId: buildId || path.basename(srcPath, '.src'), profile: 'max' });
    const artifact = path.join(outDir, `${buildId || path.basename(srcPath, '.src')}.lua`);
    fs.writeFileSync(artifact, r.code, { mode: 0o600 });
    return reply({ ok: true, artifact });
  }

  if (lang === 'js') {
    if (!licenseConfig || licenseConfig.v !== 1) fail('INVALID_FORMAT', 'licenseConfig invalid (v:1 required)');
    const { protect } = await import(ENGINE('node/src/index.js'));
    const entry = path.join(outDir, 'entry.js');
    fs.writeFileSync(entry, src, { mode: 0o600 });
    const r = await protect({ entry, out: path.join(outDir, 'dist'), profile: 'standard', licenseConfig });
    return reply({ ok: true, artifact: r.out });
  }

  if (lang === 'go') {
    const go = await import(ENGINE('go/src/index.js'));
    if (!go.hasGo()) return reply({ ok: false, code: 'TOOLCHAIN_MISSING', message: 'go toolchain not found' });
    const entry = path.join(outDir, 'main.go');
    fs.writeFileSync(entry, src, { mode: 0o600 });
    const r = await go.protect({ entry, out: path.join(outDir, 'dist'), profile: 'standard', licenseConfig });
    return reply({ ok: true, artifact: r.out });
  }

  if (lang === 'rust') {
    const rs = await import(ENGINE('rust/src/index.js'));
    if (!rs.hasCargo()) return reply({ ok: false, code: 'TOOLCHAIN_MISSING', message: 'cargo toolchain not found' });
    const entry = path.join(outDir, 'main.rs');
    fs.writeFileSync(entry, src, { mode: 0o600 });
    const r = await rs.protect({ entry, out: path.join(outDir, 'dist'), profile: 'standard', licenseConfig });
    return reply({ ok: true, artifact: r.out });
  }

  fail('INVALID_FORMAT', 'unsupported lang');
}

run().catch((e) => {
  // engine/parse errors keep Node's shape: code from the error when present
  const code = typeof e?.code === 'string' ? e.code : 'BUILD_FAILED';
  reply({ ok: false, code: String(code).slice(0, 64), message: String(e?.message || e).slice(0, 500) });
});
