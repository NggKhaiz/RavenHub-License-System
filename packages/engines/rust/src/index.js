/**
 * FoxForge engine — Rust.
 * Generates a wrapper crate: gate() runs BEFORE user main:
 *   1. offline precheck (pure-Rust SHA-256/HMAC, no crates.io deps → offline build)
 *   2. online validate unless profile=lite
 * Build: cargo build --release (strip+lto+panic=abort). Missing cargo → TOOLCHAIN_MISSING.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REQUIRED_CFG = ['v', 'slug', 'apiBase', 'checkSalt', 'hwidSalt', 'publicKey'];

export function hasCargo() {
  try {
    const r = spawnSync('cargo', ['--version'], { encoding: 'utf8', timeout: 5000 });
    return r.status === 0;
  } catch { return false; }
}

function toolchainError() {
  const e = new Error(
    'cargo toolchain not found — install Rust (or use server build). Refusing to emit an ungated binary (fail-closed).'
  );
  e.code = 'TOOLCHAIN_MISSING';
  return e;
}

export function renderSources(licenseConfig, profile, entryFileName) {
  const q = (s) => JSON.stringify(String(s ?? ''));
  const cfgLines = [
    `slug=${licenseConfig.slug}`,
    `apiBase=${licenseConfig.apiBase || ''}`,
    `checkSalt=${licenseConfig.checkSalt}`,
    `hwidSalt=${licenseConfig.hwidSalt || ''}`,
    `publicKey=${licenseConfig.publicKey || ''}`,
    `profile=${profile}`,
  ].join('\\n');

  const cargo = `[package]
name = "foxforge_build"
version = "0.1.0"
edition = "2021"

[profile.release]
opt-level = "z"
lto = true
codegen-units = 1
panic = "abort"
strip = true
`;

  // wrapper main: gate first, then user's main (user file must expose fn main())
  const mainRs = `// FoxForge generated wrapper — do not edit.
mod ff_license;
#[path = ${JSON.stringify(entryFileName)}]
mod user_entry;

fn main() {
    ff_license::gate();
    user_entry::main();
}
`;

  // Pure-Rust SHA-256 + HMAC (FIPS180-4 / RFC2104) — zero external deps.
  const licenseRs = String.raw`//! FoxForge license gate (generated) — std-only, no crates.io.
use std::io::Read;
use std::process::exit;

const CFG: &str = "CFG_PLACEHOLDER";

fn cfg_get(k: &str) -> String {
    for line in CFG.lines() {
        if let Some((a, b)) = line.split_once('=') {
            if a == k { return b.to_string(); }
        }
    }
    String::new()
}

fn deny() -> ! {
    eprintln!("license check failed");
    exit(3);
}

// ── SHA-256 (FIPS 180-4) ──
const K: [u32; 64] = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
];

fn sha256(msg: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19,
    ];
    let bitlen = (msg.len() as u64).wrapping_mul(8);
    let mut data = msg.to_vec();
    data.push(0x80);
    while data.len() % 64 != 56 { data.push(0); }
    data.extend_from_slice(&bitlen.to_be_bytes());
    for chunk in data.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[i*4], chunk[i*4+1], chunk[i*4+2], chunk[i*4+3]]);
        }
        for i in 16..64 {
            let s0 = w[i-15].rotate_right(7) ^ w[i-15].rotate_right(18) ^ (w[i-15] >> 3);
            let s1 = w[i-2].rotate_right(17) ^ w[i-2].rotate_right(19) ^ (w[i-2] >> 10);
            w[i] = w[i-16].wrapping_add(s0).wrapping_add(w[i-7]).wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) =
            (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let mj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(mj);
            hh = g; g = f; f = e;
            e = d.wrapping_add(t1);
            d = c; c = b; b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a); h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c); h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e); h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g); h[7] = h[7].wrapping_add(hh);
    }
    let mut out = [0u8; 32];
    for i in 0..8 { out[i*4..i*4+4].copy_from_slice(&h[i].to_be_bytes()); }
    out
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k = key.to_vec();
    if k.len() > 64 { k = sha256(&k).to_vec(); }
    while k.len() < 64 { k.push(0); }
    let mut ipad = Vec::with_capacity(64 + msg.len());
    let mut opad = [0u8; 64];
    for i in 0..64 {
        ipad.push(k[i] ^ 0x36);
        opad[i] = k[i] ^ 0x5c;
    }
    ipad.extend_from_slice(msg);
    let inner = sha256(&ipad);
    let mut outer = opad.to_vec();
    outer.extend_from_slice(&inner);
    sha256(&outer)
}

fn to_hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{:02x}", x)).collect()
}

fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 { return None; }
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(s.len() / 2);
    for i in (0..bytes.len()).step_by(2) {
        let hi = (bytes[i] as char).to_digit(16)?;
        let lo = (bytes[i+1] as char).to_digit(16)?;
        out.push((hi * 16 + lo) as u8);
    }
    Some(out)
}

fn precheck(key: &str) -> bool {
    let k = key.trim().to_uppercase();
    let parts: Vec<&str> = k.split('-').collect();
    if parts.len() < 3 { return false; }
    let chk = parts[parts.len()-1];
    let body = parts[parts.len()-2];
    let prefix = parts[..parts.len()-2].join("-");
    if body.len() != 16 || prefix.len() < 1 || prefix.len() > 32 { return false; }
    if hex_decode(chk).is_none() { return false; }
    let salt = match hex_decode(&cfg_get("checkSalt")) {
        Some(s) if s.len() >= 8 => s,
        _ => return false,
    };
    let (domain, n): (String, usize) = match chk.len() {
        16 => (format!("FF1|keycheck2|{}|{}", prefix, body), 16),
        8  => (format!("FF1|keycheck|{}|{}", prefix, body), 8),
        _  => return false,
    };
    let mac = hmac_sha256(&salt, domain.as_bytes());
    let expect = to_hex(&mac)[..n].to_uppercase();
    constant_time_eq(expect.as_bytes(), chk.to_uppercase().as_bytes())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() { return false; }
    let mut d = 0u8;
    for i in 0..a.len() { d |= a[i] ^ b[i]; }
    d == 0
}

fn hwid() -> String {
    let mut msg = Vec::new();
    if let Ok(h) = std::env::var("HOSTNAME") { msg.extend_from_slice(h.as_bytes()); }
    msg.push(0);
    if let Ok(u) = std::env::var("USER") { msg.extend_from_slice(u.as_bytes()); }
    if let Ok(b) = std::fs::read("/etc/machine-id") { msg.extend_from_slice(&b); }
    else if let Ok(p) = std::env::var("HOME") {
        if let Ok(b) = std::fs::read(format!("{}/.foxforge-hwid", p)) { msg.extend_from_slice(&b); }
    }
    to_hex(&sha256(&msg))
}

fn online(key: &str) -> bool {
    let api = cfg_get("apiBase");
    if api.is_empty() { return true; }
    let api = api.trim_end_matches('/').to_string();
    let body = format!(
        "{{\"slug\":\"{}\",\"key\":\"{}\",\"hwid\":\"{}\"}}",
        cfg_get("slug"), key, hwid()
    );
    // std-only HTTP POST (http crate unavailable offline) — use raw TcpStream for http://
    // For https endpoints the host must provide transport; fail-closed on parse issues.
    post_json(&api, &body)
}

fn post_json(api: &str, body: &str) -> bool {
    let rest = match api.strip_prefix("http://") { Some(r) => r, None => return false };
    let (hostport, _path) = match rest.split_once('/') { Some((h, p)) => (h, format!("/{}", p)), None => (rest, "/".to_string()) };
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) => (h.to_string(), p.parse::<u16>().unwrap_or(80)),
        None => (hostport.to_string(), 80u16),
    };
    use std::io::Write;
    use std::net::TcpStream;
    let path = if api[7..].contains('/') { format!("/{}", api[7..].splitn(2, '/').nth(1).unwrap_or("")) } else { "/".to_string() };
    let path = format!("{}/api/v1/validate", path.trim_end_matches('/'));
    let mut stream = match TcpStream::connect((host.as_str(), port)) { Ok(s) => s, Err(_) => return false };
    let req = format!(
        "POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        path, hostport, body.len(), body
    );
    if stream.write_all(req.as_bytes()).is_err() { return false; }
    let mut resp = String::new();
    if stream.read_to_string(&mut resp).is_err() { return false; }
    let json_part = match resp.split("\r\n\r\n").nth(1) { Some(j) => j, None => return false };
    // tolerate chunked encoding crudely: look for "valid":true
    json_part.replace("\r\n", "").contains("\"valid\":true")
}

pub fn gate() {
    let mut key = std::env::var("FOXFORGE_LICENSE_KEY").unwrap_or_default();
    if key.is_empty() {
        if let Ok(b) = std::fs::read_to_string(".foxforge-key") {
            key = b.trim().to_string();
        }
    }
    if key.is_empty() || !precheck(&key) { deny(); }
    if cfg_get("profile") != "lite" && !cfg_get("apiBase").is_empty() {
        if !online(&key) { deny(); }
    }
}
`;

  return {
    'Cargo.toml': cargo,
    'src/main.rs': mainRs,
    'src/ff_license.rs': licenseRs.replace('CFG_PLACEHOLDER', cfgLines),
    [entryFileName]: null,
  };
}

export async function protect({ entry, out, profile = 'standard', licenseConfig }) {
  const t0 = Date.now();
  if (!licenseConfig || licenseConfig.v !== 1) throw new Error('licenseConfig invalid (v:1 required)');
  for (const k of REQUIRED_CFG) {
    if (licenseConfig[k] === undefined || licenseConfig[k] === null || licenseConfig[k] === '') {
      if (k === 'apiBase') continue;
      throw new Error(`licenseConfig missing ${k}`);
    }
  }
  if (!['lite', 'standard', 'extreme'].includes(profile)) throw new Error('profile must be lite|standard|extreme');
  if (!hasCargo()) throw toolchainError();

  const src = fs.readFileSync(entry, 'utf8');
  if (!/fn\s+main\s*\(/.test(src)) throw new Error('entry must contain fn main()');
  const entryName = path.basename(entry);
  if (!entryName.endsWith('.rs')) throw new Error('entry must be a .rs file');

  fs.mkdirSync(path.join(out, 'src'), { recursive: true });
  const sources = renderSources(licenseConfig, profile, entryName);
  delete sources[entryName];
  fs.writeFileSync(path.join(out, 'Cargo.toml'), sources['Cargo.toml']);
  fs.writeFileSync(path.join(out, 'src', 'main.rs'), sources['src/main.rs']);
  fs.writeFileSync(path.join(out, 'src', 'ff_license.rs'), sources['src/ff_license.rs']);
  fs.writeFileSync(path.join(out, 'src', entryName), src);

  const binName = 'foxforge_build' + (process.platform === 'win32' ? '.exe' : '');
  const r = spawnSync('cargo', ['build', '--release', '--offline'], {
    cwd: out, encoding: 'utf8', timeout: 180_000,
  });
  if (r.status !== 0) {
    const e = new Error(`cargo build failed: ${(r.stderr || r.stdout || '').slice(0, 2000)}`);
    e.code = 'BUILD_FAILED';
    throw e;
  }
  const binPath = path.join(out, 'target', 'release', binName);
  return {
    out: binPath,
    profile,
    toolchain: 'cargo',
    stripped: true,
    ms: Date.now() - t0,
    files: [entryName, 'src/main.rs', 'src/ff_license.rs', 'Cargo.toml', binPath],
  };
}

export default { protect, hasCargo, renderSources };
