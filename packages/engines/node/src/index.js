/**
 * FoxForge Node engine — protect pipeline:
 *   wrapper (license guard first) → esbuild bundle → obfuscate (profile)
 *   → bytenode .jsc → standalone loader (zero deps) → shred intermediates
 *
 * Profiles:
 *   lite      — server-safe (small RAM), fast; string array on, no CFF
 *   standard  — balanced CFF + dead code + split strings
 *   extreme   — max transform + self-defending + RC4 string array
 *               (auto-relaxes debug guards for tiny bundles to avoid OOM)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';
import obfuscator from 'javascript-obfuscator';
import bytenode from 'bytenode';
import { cfgMac } from '../../../sdk-node/src/cfgmac.js';

const require_ = createRequire(import.meta.url);

const NATIVE_EXTERNALS = [
  'better-sqlite3', 'sqlite3', 'fsevents', 'bindings', 'node-gyp-build',
  'canvas', 'sharp', 'usb', 'serialport', 'bluetooth-hci-socket',
];

const PROFILES = {
  lite: {
    compact: true,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    stringArray: true,
    stringArrayThreshold: 0.75,
    stringArrayWrap: true,
    stringArrayEncoding: [],
    splitStrings: false,
    selfDefending: false,
    debugProtection: false,
    transformObjectKeys: true,
    unicodeEscapeSequence: false,
    numbersToExpressions: false,
  },
  standard: {
    compact: true,
    controlFlowFlattening: false, // enabled conditionally below
    controlFlowFlatteningThreshold: 0.4,
    deadCodeInjection: true,
    deadCodeInjectionThreshold: 0.12,
    stringArray: true,
    stringArrayThreshold: 0.8,
    stringArrayWrap: true,
    stringArrayEncoding: ['base64'],
    stringArrayRotate: true,
    stringArrayShuffle: true,
    splitStrings: true,
    splitStringsChunkLength: 8,
    selfDefending: false,
    debugProtection: false,
    transformObjectKeys: true,
    numbersToExpressions: true,
    renameProperties: false,
  },
  extreme: {
    compact: true,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.7,
    deadCodeInjection: true,
    deadCodeInjectionThreshold: 0.25,
    stringArray: true,
    stringArrayThreshold: 0.95,
    stringArrayWrap: true,
    stringArrayEncoding: ['rc4'],
    stringArrayRotate: true,
    stringArrayShuffle: true,
    splitStrings: true,
    splitStringsChunkLength: 6,
    selfDefending: true,
    debugProtection: false, // interval guard breaks unattended CI runs; kept off deliberately
    transformObjectKeys: true,
    numbersToExpressions: true,
    simplify: true,
    renameGlobals: false,
  },
};

export const PROFILE_NAMES = Object.keys(PROFILES);

function profileOptions(profile, bundleBytes) {
  const base = PROFILES[profile];
  if (!base) throw new Error(`unknown profile "${profile}" (choose ${PROFILE_NAMES.join('|')})`);
  const opts = { ...base, seed: crypto.randomInt(1, 2 ** 31 - 1) };
  // tiny bundles + selfDefending/debug = OOM/false-positive risk → relax
  if (bundleBytes < 16 * 1024) {
    if (opts.selfDefending) opts.selfDefending = false;
    if (opts.controlFlowFlattening) opts.controlFlowFlatteningThreshold = Math.min(opts.controlFlowFlatteningThreshold, 0.5);
  }
  return opts;
}

/** Generate the license-guard wrapper (guard runs BEFORE any user code). */
function wrapperSource(licenseConfig, entryAbs, sdkAbs) {
  return `// FoxForge protected entry — generated, do not edit
const __ff_cfg = ${JSON.stringify(licenseConfig)};
const { enforceLicense } = require(${JSON.stringify(sdkAbs)});
(async () => {
  await enforceLicense(__ff_cfg, { exitOnFail: true, quiet: false, requireCfgMac: true });
  require(${JSON.stringify(entryAbs)});
})().catch(() => { process.exit(1); });
`;
}

/**
 * @param {object} args
 * @param {string} args.entry user entry file
 * @param {string} args.out output directory
 * @param {'lite'|'standard'|'extreme'} [args.profile]
 * @param {object} args.licenseConfig {v,slug,apiBase,checkSalt,hwidSalt,publicKey,serverIdentity?}
 * @returns {Promise<{out:string, files:object, profile:string, ms:number, bytes:object}>}
 */
export async function protect({ entry, out, profile = 'standard', licenseConfig }) {
  const t0 = Date.now();
  const entryAbs = path.resolve(entry);
  if (!fs.existsSync(entryAbs)) throw new Error(`entry not found: ${entryAbs}`);
  if (!licenseConfig || licenseConfig.v !== 1) throw new Error('licenseConfig invalid (v:1 required)');

  const outDir = path.resolve(out || './dist');
  const work = path.join(outDir, '.work');
  fs.mkdirSync(work, { recursive: true });

  const sdkAbs = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../sdk-node/src/index.js');
  if (!fs.existsSync(sdkAbs)) throw new Error(`sdk not found: ${sdkAbs}`);

  // 1. wrapper + bundle
  const wrapper = path.join(work, '__ff_entry.js');
  const embeddedCfg = { ...licenseConfig, cfgMac: cfgMac(licenseConfig) };
  fs.writeFileSync(wrapper, wrapperSource(embeddedCfg, entryAbs, sdkAbs));
  const bundlePath = path.join(work, 'bundle.js');
  await esbuild.build({
    entryPoints: [wrapper],
    outfile: bundlePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    minify: false,
    logLevel: 'silent',
    legalComments: 'none',
    external: NATIVE_EXTERNALS,
  });
  const bundleBytes = fs.statSync(bundlePath).size;

  // 2. obfuscate
  const obfPath = path.join(work, 'bundle.obf.js');
  const result = obfuscator.obfuscate(fs.readFileSync(bundlePath, 'utf8'), profileOptions(profile, bundleBytes));
  fs.writeFileSync(obfPath, result.getObfuscatedCode());

  // 3. bytecode (Module.wrap semantics)
  const jscPath = path.join(outDir, 'bundle.jsc');
  await bytenode.compileFile({ filename: obfPath, output: jscPath, compileAsModule: true, compress: true });

  // 4. standalone loader (zero dependencies; embeds jsc integrity hash)
  const jscHash = crypto.createHash('sha256').update(fs.readFileSync(jscPath)).digest('hex');
  const loaderPath = path.join(outDir, 'loader.js');
  fs.writeFileSync(loaderPath, loaderSource(jscHash, licenseConfig.slug), { mode: 0o755 });

  // 5. shred intermediates (overwrite + unlink)
  shred(bundlePath); shred(obfPath); shred(wrapper);
  try { fs.rmdirSync(work); } catch { /* keep dir if something remains */ }

  // 6. sidecar metadata (public info only — no salts)
  fs.writeFileSync(
    path.join(outDir, 'ff-meta.json'),
    JSON.stringify({ v: 1, slug: licenseConfig.slug, profile, builtAt: new Date().toISOString(), node: process.version }, null, 2)
  );

  return {
    out: outDir,
    profile,
    ms: Date.now() - t0,
    files: { loader: 'loader.js', bytecode: 'bundle.jsc', meta: 'ff-meta.json' },
    bytes: {
      jsc: fs.statSync(jscPath).size,
      loader: fs.statSync(loaderPath).size,
      sourceBundle: bundleBytes,
    },
  };
}

function shred(file) {
  try {
    if (!fs.existsSync(file)) return;
    const size = fs.statSync(file).size;
    fs.writeFileSync(file, crypto.randomBytes(Math.max(16, Math.min(size, 65536))));
    fs.unlinkSync(file);
  } catch { /* best effort */ }
}

/**
 * Standalone loader — inlined V8 bytecode runner (bytenode algorithm, MIT),
 * zero runtime dependencies, integrity-checked, fail-closed with clear
 * version-mismatch diagnostics.
 */
function loaderSource(jscSha256, slug) {
  return `#!/usr/bin/env node
// FoxForge loader — generated, do not edit. Zero-dependency V8 bytecode runner.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const crypto = require('crypto');

const JSC = path.join(__dirname, 'bundle.jsc');
const EXPECT_SHA256 = ${JSON.stringify(jscSha256)};
const SLUG = ${JSON.stringify(slug)};

function fail(msg) {
  // fail-closed, no stack leak
  process.stderr.write('[app] ' + msg + '\\n');
  process.exit(1);
}

if (!fs.existsSync(JSC)) fail('runtime data missing');
let buf = fs.readFileSync(JSC);
if (crypto.createHash('sha256').update(buf).digest('hex') !== EXPECT_SHA256) {
  fail('integrity check failed'); // tampered payload
}

// brotli-compressed bytecode support
const MAGIC = Buffer.from([0xde, 0xc0]); // V8 cachedData magic (2 bytes @offset 2)
if (!(buf.length > 4 && buf.subarray(2, 4).equals(MAGIC))) {
  try { buf = zlib.brotliDecompressSync(buf); } catch { fail('corrupt bytecode'); }
}
if (!(buf.length > 28 && buf.subarray(2, 4).equals(MAGIC))) fail('incompatible bytecode — rebuild with this Node major version');

// patch flag-hash (bytenode algorithm): copy runtime flag hash from a dummy compile
const dummy = new vm.Script('"\\\\u0ca0_\\\\u0ca0"', { produceCachedData: true });
const dummyBuf = (dummy.createCachedData && dummy.createCachedData()) || dummy.cachedData;
if (dummyBuf && dummyBuf.length >= 16) dummyBuf.subarray(12, 16).copy(buf, 12);

// source-length field → dummy source of matching length (V8 accepts cachedData)
const srcLen = buf.readUInt32LE(8);
const dummySrc = srcLen > 1 ? '"' + '\\u200b'.repeat(srcLen - 2) + '"' : '""';
let script;
try {
  script = new vm.Script(dummySrc, { filename: 'bundle.jsc' , cachedData: buf });
} catch (e) {
  fail('vm init failed — rebuild with the same Node major version');
}
if (script.cachedDataRejected) {
  fail('bytecode VM mismatch — rebuild on Node ' + process.versions.node);
}
const wrapper = script.runInThisContext();
if (typeof wrapper !== 'function') fail('invalid runtime');
const mod = { exports: {} };
wrapper(mod.exports, require, mod, __filename, path.join(__dirname, 'bundle.jsc'));
module.exports = mod.exports;
`;
}
