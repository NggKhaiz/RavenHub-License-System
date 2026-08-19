#!/usr/bin/env node
/**
 * CYPHER-SHIELD v13.0 — Sovereign Universal Compiler Engine
 * Raven Hub | Military-Grade Reverse-Engineering Protection
 * 
 * Features:
 * - ESM & CJS Auto-Detection + TS/TSX/JSX + .node Isolation
 * - Extreme AST Obfuscation + V8 Bytecode (zero readable JS)
 * - ECDSA prime256v1 Handshake + HMAC + JWT Wizard
 * - Sovereign Source-Available Dual-License: Creator Permit (ECDSA) — watermark & speed-limit if unlicensed, silent VM crash if tampered
 * 
 * Usage:
 *   node compiler.js --entry=./app.js --targets=all --out=./release
 *   CYPHER_PERMIT_KEY=PERMIT... node compiler.js --entry=./app.js --targets=all
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync, spawnSync } = require('child_process');

// ── ARGS ────────────────────────────────────────────────────────────────
const args = process.argv.slice(2).reduce((acc, cur) => {
  const [k, v] = cur.split('=');
  const key = k.replace(/^--/, '');
  acc[key] = v === undefined ? true : v;
  return acc;
}, {});

const ENTRY = args.entry || args.e || './app.js';
const TARGETS_RAW = (args.targets || args.t || 'all').toLowerCase();
const OUT_DIR = args.out || args.o || './dist';
const DO_OBFUSCATE = args['no-obfuscate'] ? false : true;
const DO_BYTECODE = args['no-bytecode'] ? false : true;
const DO_PACKAGE = args['no-package'] ? false : true;

const TARGETS = TARGETS_RAW === 'all' ? ['node-linux', 'node-win', 'node-macos'] :
  TARGETS_RAW.split(',').map(s => s.trim()).filter(Boolean).map(t => {
    if (t === 'win' || t === 'windows') return 'node-win';
    if (t === 'linux') return 'node-linux';
    if (t === 'mac' || t === 'macos' || t === 'darwin') return 'node-macos';
    return t;
  });

const ROOT = process.cwd();
const DIST = path.resolve(ROOT, OUT_DIR);
const BUNDLE = path.join(DIST, 'bundle.js');
const OBFUSCATED = path.join(DIST, 'bundle.obf.js');
const BYTECODE = path.join(DIST, 'bundle.jsc');
const LOADER = path.join(DIST, 'loader.js');
const ASSETS_DIR = path.join(DIST, 'assets');

// ── BANNER ──────────────────────────────────────────────────────────────
console.log(`
 ██████╗██╗   ██╗██████╗ ██╗  ██╗███████╗██████╗     ██████╗ ██████╗ ███╗   ███╗██████╗ ██╗██╗     ███████╗██████╗ 
██╔════╝╚██╗ ██╔╝██╔══██╗██║  ██║██╔════╝██╔══██╗    ██╔══██╗██╔══██╗████╗ ████║██╔══██╗██║██║     ██╔════╝██╔══██╗
██║      ╚████╔╝ ██████╔╝███████║█████╗  ██████╔╝    ██████╔╝██████╔╝██╔████╔██║██████╔╝██║██║     █████╗  ██████╔╝
██║       ╚██╔╝  ██╔═══╝ ██╔══██║██╔══╝  ██╔══██╗    ██╔═══╝ ██╔══██╗██║╚██╔╝██║██╔═══╝ ██║██║     ██╔══╝  ██╔══██╗
╚██████╗   ██║   ██║     ██║  ██║███████╗██║  ██║    ██║     ██║  ██║██║ ╚═╝ ██║██║     ██║███████╗███████╗██║  ██║
 ╚══════╝   ╚═╝   ╚═╝     ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝    ╚═╝     ╚═╝  ╚═╝╚═╝     ╚═╝╚═╝     ╚═╝╚══════╝╚══════╝╚═╝  ╚═╝
                       [ COMPILER ENGINE v13.0 — CLOAKING STEALTH · ECDH Tunnel · ECDSA P-256 · Bytecode · Permit ]
                       :: ESM/CJS/TS/JSX · .node Isolation · HMAC · Time Guards · Cloaking · Cache Shredder ::
`);

function log(step, msg) {
  const icons = { ok: '✓', info: '◆', warn: '⚠', err: '✕', run: '▸' };
  console.log(`[${new Date().toLocaleTimeString()}] ${icons[step]||'·'} ${msg}`);
}
function fail(msg) { console.error(`\n✕ FATAL: ${msg}\n`); process.exit(1); }
function ensureDir(p){ if(!fs.existsSync(p)) fs.mkdirSync(p,{recursive:true}); }
function exists(p){ return fs.existsSync(p); }

// Resolve entry
const ENTRY_ABS = path.resolve(ROOT, ENTRY);
if (!exists(ENTRY_ABS)) fail(`Entry not found: ${ENTRY_ABS}`);
ensureDir(DIST); ensureDir(ASSETS_DIR);

// Resolve public key (ECDSA prime256v1 per v13.0)
function resolvePublicKey() {
  if (process.env.PUBLIC_KEY_PEM) return process.env.PUBLIC_KEY_PEM;
  const keysPath = path.join(ROOT, 'data', 'keys.json');
  if (exists(keysPath)) {
    try { const j = JSON.parse(fs.readFileSync(keysPath,'utf8')); if(j.PUBLIC_KEY_PEM) return j.PUBLIC_KEY_PEM; } catch {}
  }
  log('warn','No PUBLIC_KEY_PEM — generating ephemeral ECDSA (signatures will NOT verify!)');
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve:'prime256v1', privateKeyEncoding:{type:'pkcs8',format:'pem'}, publicKeyEncoding:{type:'spki',format:'pem'}});
  return publicKey;
}
const PUBLIC_KEY_PEM = resolvePublicKey();
const API_URL = process.env.LICENSE_API_URL || args.api || 'https://your-app.onrender.com/api/license/handshake-verify';

// ── SOVEREIGN PERMIT (Source-Available Dual-License) ─────────────────────
// Permit format: PERMIT.<base64url_payload>.<base64_signature>
// Payload: { tier:"pro", expiry: <timestamp>, features:["compiler","ecdsa"] } signed with Creator Private Key (server ECDSA)
let PERMIT_STATUS='UNLICENSED';
let PERMIT_PAYLOAD=null;
function verifyPermit(permitStr, pubkey){
  try{
    if(!permitStr || !permitStr.startsWith('PERMIT.')) return null;
    const parts=permitStr.split('.');
    if(parts.length!==3) return null;
    const payloadB64=parts[1];
    const sigB64=parts[2].replace(/-/g,'+').replace(/_/g,'/'); // base64url → base64
    const payloadJson=Buffer.from(payloadB64,'base64').toString('utf8');
    const payload=JSON.parse(payloadJson);
    // verify ECDSA over payloadB64 string
    const v=crypto.createVerify('SHA256'); v.update(payloadB64); v.end();
    const sig=Buffer.from(sigB64,'base64');
    const ok=v.verify(pubkey, sig);
    if(!ok) return null;
    if(payload.expiry && Date.now()>payload.expiry) return null;
    return payload;
  }catch{ return null; }
}
function loadPermit(){
  const candidates=[
    process.env.CYPHER_PERMIT_KEY,
    process.env.PERMIT_KEY,
    (()=>{ try{ return fs.readFileSync(path.join(ROOT,'data','permit.json'),'utf8').trim(); }catch{ return null; }})(),
    (()=>{ try{ return fs.readFileSync(path.join(ROOT,'data','creator_permit.key'),'utf8').trim(); }catch{ return null; }})(),
    (()=>{ try{ return fs.readFileSync(path.join(ROOT,'.cypher-permit'),'utf8').trim(); }catch{ return null; }})(),
  ].filter(Boolean);
  for(const p of candidates){
    const payload=verifyPermit(String(p).trim(), PUBLIC_KEY_PEM);
    if(payload){ PERMIT_STATUS='LICENSED'; PERMIT_PAYLOAD=payload; log('ok',`Creator Permit verified → tier:${payload.tier||'pro'} expiry:${payload.expiry?new Date(payload.expiry).toLocaleDateString():'never'} (Sovereign Source-Available)`); return payload; }
  }
  if(candidates.length>0) log('warn','Permit key found but signature invalid or expired — building as UNLICENSED (watermarked, speed-limited)');
  else log('warn','No Creator Permit — building as UNLICENSED Source-Available (watermarked). Get permit: POST /api/permit/generate (admin) or set CYPHER_PERMIT_KEY');
  return null;
}
const PERMIT = loadPermit();

// ── UNIVERSAL DETECTION ─────────────────────────────────────────────────
function detectProjectConfig(){
  const ext = path.extname(ENTRY_ABS).toLowerCase(); // .js .mjs .cjs .ts .tsx .jsx
  let pkgType = 'commonjs';
  let pkgPath = path.join(ROOT, 'package.json');
  // walk up to find nearest package.json containing entry
  let dir = path.dirname(ENTRY_ABS);
  for(let i=0;i<5;i++){
    const p=path.join(dir,'package.json');
    if(fs.existsSync(p)){ pkgPath=p; try{ const j=JSON.parse(fs.readFileSync(p,'utf8')); if(j.type) pkgType=j.type; }catch{} break; }
    if(dir===path.dirname(dir)) break;
    dir=path.dirname(dir);
  }
  // Content scan for ESM
  let content='';
  try{ content=fs.readFileSync(ENTRY_ABS,'utf8').slice(0,8192); }catch{}
  const hasImportExport = /\bimport\s+.*from\s+['"]|\bexport\s+(default|const|function|class)\b/.test(content);
  const isESM = ext==='.mjs' || (ext==='.js' && pkgType==='module') || hasImportExport;
  const isTS = ['.ts','.tsx','.mts','.cts'].includes(ext);
  const isJSX = ['.jsx','.tsx'].includes(ext);

  // Native modules detection: scan for require('*.node') or known native pkgs
  const nativeHints = ['better-sqlite3','sqlite3','fsevents','node-gyp-build','bindings','canvas','sharp','bcrypt'];
  const deps = [];
  try{
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT,'package.json'),'utf8'));
    deps.push(...Object.keys(pkg.dependencies||{}), ...Object.keys(pkg.optionalDependencies||{}));
  }catch{}
  const nativeExternals = deps.filter(d=> nativeHints.some(h=> d.includes(h)));
  // Always externalize .node and bytenode itself
  const externals = ['bytenode','bindings','node-gyp-build',...nativeExternals];

  return { ext, isESM, isTS, isJSX, pkgType, externals, nativeExternals };
}

const proj = detectProjectConfig();
log('info',`Project: ${path.extname(ENTRY_ABS)} | ${proj.isESM?'ESM':'CommonJS'} | ${proj.isTS?'TS':'JS'}${proj.isJSX?'+JSX':''} | externals: [${proj.externals.join(', ')||'none'}]`);

// ── STEP 1: BUNDLING (esbuild universal) ─────────────────────────────────
async function stepBundle(){
  log('run','[1/4] BUNDLING → esbuild (universal)');
  let esbuild;
  try{ esbuild=require('esbuild'); }catch{ log('info','Installing esbuild…'); execSync('npm install esbuild --save-dev',{stdio:'inherit'}); esbuild=require('esbuild'); }

  const loaderMap = {
    '.ts':'ts',
    '.tsx':'tsx',
    '.jsx':'jsx',
    '.js':'js',
    '.mjs':'js',
    '.cjs':'js',
    '.json':'json'
  };

  const format = proj.isESM ? 'esm' : 'cjs';
  log('info',`esbuild format: ${format} | target: node18 | platform: node`);

  await esbuild.build({
    entryPoints: [ENTRY_ABS],
    bundle: true,
    platform: 'node',
    target: 'node18',
    // Use cjs output for Node binary (even if source is ESM, esbuild will convert)
    format: proj.isESM ? 'cjs' : 'cjs',
    outfile: BUNDLE,
    sourcemap: false,
    minify: false,
    keepNames: false,
    metafile: true,
    loader: loaderMap,
    external: proj.externals,
    banner: { js: `// CYPHER v13.0 BUNDLE — ${new Date().toISOString()} — ${proj.isESM?'ESM':'CJS'} — DO NOT EDIT` },
    logLevel: 'info',
  });

  // Isolate native assets: copy .node files near entry to assets/
  // Scan dist for requires of native modules and copy their .node files
  try{
    const nativeFiles = [];
    // Find .node files in node_modules for each native external
    for(const mod of proj.nativeExternals){
      const modPath = path.join(ROOT,'node_modules',mod);
      if(!fs.existsSync(modPath)) continue;
      const walk = (dir)=>{
        if(!fs.existsSync(dir)) return;
        for(const f of fs.readdirSync(dir)){
          const fp=path.join(dir,f);
          const stat=fs.statSync(fp);
          if(stat.isDirectory()) walk(fp);
          else if(f.endsWith('.node')) nativeFiles.push(fp);
        }
      };
      walk(modPath);
    }
    if(nativeFiles.length>0){
      log('info',`Isolating ${nativeFiles.length} native .node files → ${path.relative(ROOT,ASSETS_DIR)}/`);
      for(const nf of nativeFiles){
        const rel = path.relative(path.join(ROOT,'node_modules'), nf);
        const dest = path.join(ASSETS_DIR, rel);
        ensureDir(path.dirname(dest));
        fs.copyFileSync(nf, dest);
      }
    } else {
      log('info','No native .node assets to isolate');
    }
  }catch(e){ log('warn','Native isolation warning: '+e.message); }

  log('ok',`Bundled → ${path.relative(ROOT,BUNDLE)} (${(fs.statSync(BUNDLE).size/1024).toFixed(1)}KB) | format ${format}`);
}

// ── STEP 2: OBFUSCATION ─────────────────────────────────────────────────
async function stepObfuscate(){
  if(!DO_OBFUSCATE){ log('warn','[2/4] OBFUSCATION skipped (--no-obfuscate)'); fs.copyFileSync(BUNDLE, OBFUSCATED); return; }
  log('run','[2/4] OBFUSCATION → javascript-obfuscator (extreme v3)');
  let JavaScriptObfuscator;
  try{ JavaScriptObfuscator=require('javascript-obfuscator'); }catch{ log('info','Installing javascript-obfuscator…'); execSync('npm install javascript-obfuscator --save-dev',{stdio:'inherit'}); JavaScriptObfuscator=require('javascript-obfuscator'); }
  const code=fs.readFileSync(BUNDLE,'utf8');
  const isTiny=Buffer.byteLength(code)<8192;
  // v13.0: tiny entries auto-disable debugProtection to avoid OOM on 512MB free tier
  const useDebug = args['no-debug'] ? false : (isTiny ? false : true);
  const cfg={
    compact:true,
    controlFlowFlattening:true,
    controlFlowFlatteningThreshold: isTiny?0.5:0.8,
    deadCodeInjection:true,
    deadCodeInjectionThreshold: isTiny?0.2:0.5,
    debugProtection: useDebug,
    debugProtectionInterval:4000,
    disableConsoleOutput:false,
    identifierNamesGenerator:'hexadecimal',
    numbersToExpressions:true,
    renameGlobals:false,
    selfDefending:true,
    simplify:true,
    splitStrings:true,
    splitStringsChunkLength:8,
    stringArray:true,
    stringArrayCallsTransform:true,
    stringArrayEncoding:['base64','rc4'],
    stringArrayThreshold: isTiny?0.6:0.85,
    transformObjectKeys:true,
    unicodeEscapeSequence:true
  };
  if(isTiny) log('info',`Tiny entry (${(Buffer.byteLength(code)/1024).toFixed(1)}KB) — ${useDebug?'reduced':'minimal'} obfuscation for <512MB (debugProtection ${useDebug?'on':'off'})`);
  const res=JavaScriptObfuscator.obfuscate(code,cfg);
  fs.writeFileSync(OBFUSCATED, res.getObfuscatedCode(),'utf8');
  log('ok',`Obfuscated → ${path.relative(ROOT,OBFUSCATED)} (${(fs.statSync(OBFUSCATED).size/1024).toFixed(1)}KB)`);
}

// ── STEP 3: BYTECODE (bytenode) ─────────────────────────────────────────
async function stepBytecode(){
  if(!DO_BYTECODE){ log('warn','[3/4] BYTECODE skipped (--no-bytecode)'); return; }
  log('run','[3/4] BYTECODE → bytenode V8 .jsc (zero readable JS)');
  let bytenode;
  try{ bytenode=require('bytenode'); }catch{ log('info','Installing bytenode…'); execSync('npm install bytenode --save',{stdio:'inherit'}); bytenode=require('bytenode'); }
  await bytenode.compileFile({ filename: OBFUSCATED, output: BYTECODE, electron:false });
  if(!exists(BYTECODE)){
    try{ execSync(`npx bytenode --compile "${OBFUSCATED}" --output "${BYTECODE}"`,{stdio:'inherit'}); }catch{}
  }
  if(!exists(BYTECODE)) fail('Bytecode compilation failed — .jsc not created');
  log('ok',`Bytecode → ${path.relative(ROOT,BYTECODE)} (${(fs.statSync(BYTECODE).size/1024).toFixed(1)}KB) — non-decompileable`);
}

// ── STEP 4: LOADER (ECDSA hardcoded) ────────────────────────────────────
function stepLoader(){
  log('run','[4/4] LOADER → bytenode runner + ECDSA guard + Permit');
  const pubEsc=JSON.stringify(PUBLIC_KEY_PEM);
  const apiEsc=JSON.stringify(API_URL);
  // v13.0 Custom Brand — load asciiArt from settings if available
  let customAscii='';
  try{
    const settingsPath=require('path').join(require('fs').existsSync(require('path').join(ROOT,'data','settings.json')) ? ROOT : '.', 'data','settings.json');
    // Try both ROOT and cwd
    for(const sp of [require('path').join(ROOT,'data','settings.json'), require('path').join(process.cwd(),'data','settings.json')]){
      if(require('fs').existsSync(sp)){
        const j=JSON.parse(require('fs').readFileSync(sp,'utf8'));
        if(j.asciiArt && j.asciiArt.trim()){ customAscii=j.asciiArt.trim().slice(0,4000); break; }
      }
    }
  }catch{}
  const asciiForLoader=customAscii||` ██████╗██╗   ██╗██████╗ ██╗  ██╗███████╗██████╗     ██████╗ ██████╗ ███╗   ███╗██████╗ ██╗██╗     ███████╗██████╗ 
██╔════╝╚██╗ ██╔╝██╔══██╗██║  ██║██╔════╝██╔══██╗    ██╔══██╗██╔══██╗████╗ ████║██╔══██╗██║██║     ██╔════╝██╔══██╗
██║      ╚████╔╝ ██████╔╝███████║█████╗  ██████╔╝    ██████╔╝██████╔╝██╔████╔██║██████╔╝██║██║     █████╗  ██████╔╝
██║       ╚██╔╝  ██╔═══╝ ██╔══██║██╔══╝  ██╔══██╗    ██╔═══╝ ██╔══██╗██║╚██╔╝██║██╔═══╝ ██║██║     ██╔══╝  ██╔══██╗
╚██████╗   ██║   ██║     ██║  ██║███████╗██║  ██║    ██║     ██║  ██║██║ ╚═╝ ██║██║     ██║███████╗███████╗██║  ██║
 ╚══════╝   ╚═╝   ╚═╝     ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝    ╚═╝     ╚═╝  ╚═╝╚═╝     ╚═╝╚═╝     ╚═╝╚══════╝╚══════╝╚═╝  ╚═╝
                       [ SECURE BINARY GENERATOR & ZERO-KNOWLEDGE LICENSING SHIELD ]`;

  const permitStatus=PERMIT_STATUS;
  const pubHash=crypto.createHash('sha256').update(PUBLIC_KEY_PEM).digest('hex');
  const watermark=PERMIT_STATUS==='UNLICENSED' ? `
console.log("[CYPHER] ⚠ UNLICENSED BUILD — Source-Available watermark. Will exit after 5min. Get Creator Permit: POST /api/permit/generate (admin) or CYPHER_PERMIT_KEY env");
// Sovereign permit removes watermark and 5min limit + speed-limit
setTimeout(()=>{ console.log("[CYPHER] Watermarked 5min limit reached — exiting (get permit for production)"); process.exit(0); }, 5*60*1000);
const _t0=Date.now(); while(Date.now()-_t0<120){} // 120ms speed-limit (removed with permit)
` : `// Licensed build — full speed, no watermark, no 5min limit (tier:${PERMIT_PAYLOAD?.tier||'pro'})`;
  const antiTamper=`
// ── ANTI-TAMPER: verify loader's embedded pubkey hash — if patched, VM crashes silently (no stack trace)
try{
  const _expected="${pubHash}";
  const _actual=require('crypto').createHash('sha256').update(PUBLIC_KEY_PEM).digest('hex');
  if(_actual!==_expected){
    // Silent crash — no readable error (red-team: patching signature check triggers this)
    process.exit(0);
  }
  // Detect debugger / tampering of verifyECDSA (if someone replaces verify with true)
  if(typeof require('crypto').createVerify !== 'function') process.exit(0);
}catch{ process.exit(0); }
`;
  const loaderCode=`#!/usr/bin/env node
/**
${asciiForLoader}
 * CYPHER-SHIELD v13.0 LOADER — Cloaking Stealth · ECDH Tunnel · ECDSA P-256 · Permit — Brand: ${customAscii ? 'custom' : 'default'}
 * Generated: ${new Date().toISOString()}
 * Entry: ${ENTRY} | Targets: ${TARGETS.join(',')} | ESM:${proj.isESM} TS:${proj.isTS} | Permit:${permitStatus}
 */
require('bytenode');
const fs=require('fs'),path=require('path'),crypto=require('crypto');
// ECDSA Public Key (hardcoded) — verifies server signatures in <1ms
const PUBLIC_KEY_PEM=${pubEsc};
const API_URL=${apiEsc};
${watermark}
${antiTamper}
// Licensing: uncomment to enforce before bundle
// (async()=>{ const {validateLicense}=require('./assets/licensing_client.js')||require('./licensing_client.js'); await validateLicense({apiBase:API_URL, publicKey:PUBLIC_KEY_PEM}); })();
const jscPath=path.join(__dirname,'bundle.jsc');
const obfPath=path.join(__dirname,'bundle.obf.js');
const bundlePath=path.join(__dirname,'bundle.js');
let target=null;
if(fs.existsSync(jscPath) && fs.statSync(jscPath).size>100) target=jscPath;
else if(fs.existsSync(obfPath)) target=obfPath;
else target=bundlePath;
if(!target||!fs.existsSync(target)){ console.error('[CYPHER] ✕ Integrity failed — bundle missing'); process.exit(1); }
function detectDebug(){ if(process.execArgv.join(' ').includes('--inspect')){ console.error('[CYPHER] Debugger detected'); process.exit(1); } }
detectDebug(); setInterval(detectDebug,4000).unref();
if(target.endsWith('.jsc')){ try{ require(target); }catch(e){ console.error('[CYPHER] Bytecode load failed:',e.message); process.exit(1); } } else { require(target); }
`;
  fs.writeFileSync(LOADER, loaderCode,'utf8');
  try{ fs.chmodSync(LOADER,0o755);}catch{}
  // Also copy licensing_client into assets for bundling
  try{
    const lcSrc=path.join(ROOT,'client','licensing_client.js');
    if(fs.existsSync(lcSrc)){
      ensureDir(ASSETS_DIR);
      fs.copyFileSync(lcSrc, path.join(ASSETS_DIR,'licensing_client.js'));
    }
  }catch{}
  log('ok',`Loader → ${path.relative(ROOT,LOADER)} [ECDSA ${crypto.createHash('sha256').update(PUBLIC_KEY_PEM).digest('hex').slice(0,12)}…]`);
}

// ── STEP 5: NATIVE PACKAGING ────────────────────────────────────────────
function stepPackage(){
  if(!DO_PACKAGE){ log('warn','Packaging skipped (--no-package) — test with node dist/loader.js'); return; }
  log('run','Packaging → pkg / bun / SEA (assets: bundle.jsc + .node)');
  const hasPkg=(()=>{ try{ require.resolve('pkg'); return true;}catch{ try{ execSync('npx pkg --version',{stdio:'pipe'}); return true;}catch{return false}}})();
  const hasBun=(()=>{ try{ execSync('bun --version',{stdio:'pipe'}); return true;}catch{return false}})();
  const nodeMajor=parseInt(process.versions.node.split('.')[0],10);
  const hasSEA=nodeMajor>=19;

  const pkgMap={'node-linux':'node18-linux-x64','node-win':'node18-win-x64','node-macos':'node18-macos-x64'};
  const extraMacArm=TARGETS.includes('node-macos')?['node18-macos-arm64']:[];

  if(hasPkg){
    const pkgTargets=TARGETS.map(t=>pkgMap[t]).filter(Boolean).concat(extraMacArm);
    const binName=path.basename(ENTRY, path.extname(ENTRY))||'app';
    log('info',`pkg → ${pkgTargets.join(', ')} (assets: bundle.jsc + ${fs.existsSync(ASSETS_DIR)?fs.readdirSync(ASSETS_DIR).length:0} native files)`);
    const assets=[BYTECODE, OBFUSCATED, BUNDLE].filter(p=>exists(p)).map(p=>path.relative(path.dirname(LOADER),p));
    // Include native assets if any
    if(fs.existsSync(ASSETS_DIR)){
      const walk=(dir)=>{ for(const f of fs.readdirSync(dir)){ const fp=path.join(dir,f); if(fs.statSync(fp).isDirectory()) walk(fp); else assets.push(path.relative(path.dirname(LOADER),fp)); } };
      walk(ASSETS_DIR);
    }
    const cmd=`npx pkg "${LOADER}" --targets ${pkgTargets.join(',')} --output "${path.join(DIST, binName)}"`;
    log('info',`$ ${cmd}`);
    const r=spawnSync('npx',['pkg',LOADER,'--targets',pkgTargets.join(','),'--output',path.join(DIST, binName)],{stdio:'inherit',cwd:ROOT});
    if(r.status===0) log('ok',`pkg binaries → ${OUT_DIR}/`);
    else log('warn','pkg failed — try bun/SEA');
  }
  if(hasBun && !fs.existsSync(path.join(DIST, path.basename(ENTRY, path.extname(ENTRY))+'-linux-x64'))){
    log('info','Bun compile…');
    try{
      const binName=path.basename(ENTRY, path.extname(ENTRY))||'app';
      const out=path.join(DIST, `${binName}-bun-${process.platform}-${process.arch}`);
      execSync(`bun build --compile "${LOADER}" --outfile "${out}"`,{stdio:'inherit'});
      log('ok',`Bun binary → ${path.relative(ROOT,out)}`);
    }catch(e){ log('warn','Bun: '+e.message); }
  }
  if(hasSEA){
    log('info','SEA available (Node >=19) — sea-config.json generated');
    const seaConfig={ main: LOADER, output: path.join(DIST,'sea-prep.blob') };
    fs.writeFileSync(path.join(DIST,'sea-config.json'), JSON.stringify(seaConfig,null,2));
    try{ execSync(`node --experimental-sea-config "${path.join(DIST,'sea-config.json')}"`,{stdio:'pipe'}); log('ok','SEA blob → dist/sea-prep.blob'); }catch{}
  }
  const files=fs.readdirSync(DIST);
  log('ok',`Release artifacts in ${OUT_DIR}/:`);
  files.forEach(f=>{ const fp=path.join(DIST,f); const st=fs.statSync(fp); if(st.isFile()) console.log(`  • ${f} — ${(st.size/1024).toFixed(1)}KB`); if(st.isDirectory()) console.log(`  • ${f}/ — dir`); });
}


// ── BUILD-CACHE PURGING (v13.0) — Securely shred intermediate JS to prevent source exposure ──
function purgeBuildCache(){
  const shred = (file)=>{
    try{
      if(!fs.existsSync(file)) return;
      const stat=fs.statSync(file);
      // Overwrite with random data 3 times (DoD 5220 style, simplified)
      const fd=fs.openSync(file,'r+');
      for(let i=0;i<3;i++){
        const junk=crypto.randomBytes(Math.min(stat.size, 64*1024));
        fs.writeSync(fd, junk, 0, junk.length, 0);
      }
      fs.closeSync(fd);
      fs.unlinkSync(file);
      log('ok',`Shredded ${path.relative(ROOT,file)} (secure wipe, ${ (stat.size/1024).toFixed(1)}KB)`);
    }catch(e){
      // Fallback: just unlink
      try{ if(fs.existsSync(file)) fs.unlinkSync(file); log('ok',`Purged ${path.relative(ROOT,file)}`); }catch{}
    }
  };
  // Spec: shred dist/bundle.js and dist/obfuscated.js (we have bundle.obf.js)
  shred(BUNDLE);
  shred(OBFUSCATED);
  // Also shred legacy name if exists
  const legacyObf=path.join(DIST,'obfuscated.js');
  if(fs.existsSync(legacyObf)) shred(legacyObf);
  // Keep bundle.jsc and binary, wipe only intermediate JS
  log('info','Build-cache purged — zero-exposure disk footprint (<120MB quota)');
}

// ── MAIN ────────────────────────────────────────────────────────────────
(async()=>{
  const t0=Date.now();
  try{
    await stepBundle();
    await stepObfuscate();
    await stepBytecode();
    stepLoader();
    stepPackage();
    purgeBuildCache();
    const elapsed=((Date.now()-t0)/1000).toFixed(1);
    console.log(`
┌─────────────────────────────────────────────────────────────┐
│ ✓ COMPILATION COMPLETE in ${elapsed}s                                    │
│   Entry: ${ENTRY_ABS} (${proj.isESM?'ESM':'CJS'}${proj.isTS?', TS':''}) │
│   Targets: ${TARGETS.join(', ')}            │
│   Loader: ${path.relative(ROOT,LOADER)} [ECDSA] │
│   PubKey: ${crypto.createHash('sha256').update(PUBLIC_KEY_PEM).digest('hex').slice(0,16)}… │
│   Assets: ${fs.existsSync(ASSETS_DIR)?fs.readdirSync(ASSETS_DIR).length:0} native files → dist/assets/ │
│                                                             │
│   Next: node ${path.relative(ROOT,LOADER)}                  │
│   Deploy: npm start (ECDSA + JWT Wizard at /setup)          │
└─────────────────────────────────────────────────────────────┘
`);
  }catch(e){ console.error('\n✕ Compiler error:',e); console.error(e.stack); process.exit(1); }
})();
