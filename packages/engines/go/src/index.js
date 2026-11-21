/**
 * FoxForge engine — Go.
 * Wraps a user's main package with an init()-time license gate (runs before main):
 *   1. offline precheck (HMAC-SHA256 v1/v2, constant-time compare)
 *   2. online validate (POST /api/v1/validate) unless profile=lite
 * Build: `go build -trimpath -ldflags "-s -w"` (+ garble when available/extreme).
 * Fail-closed: no toolchain → TOOLCHAIN_MISSING (never ships an ungated binary).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REQUIRED_CFG = ['v', 'slug', 'apiBase', 'checkSalt', 'hwidSalt', 'publicKey'];

export function hasGo() {
  try {
    const r = spawnSync('go', ['version'], { encoding: 'utf8', timeout: 5000 });
    return r.status === 0;
  } catch { return false; }
}

export function hasGarble() {
  try {
    const r = spawnSync('garble', ['version'], { encoding: 'utf8', timeout: 5000 });
    return r.status === 0;
  } catch { return false; }
}

function toolchainError(lang) {
  const e = new Error(
    `${lang} toolchain not found — install it (or use server build). Refusing to emit an ungated binary (fail-closed).`
  );
  e.code = 'TOOLCHAIN_MISSING';
  return e;
}

/** Render the generated sources (exported for tests / inspection). */
export function renderSources(licenseConfig, profile, entryFileName) {
  const q = (s) => JSON.stringify(String(s ?? ''));
  const cfgGo = [
    'package main',
    '',
    '// FoxForge generated license gate — do not edit.',
    'var ffCfg = map[string]string{',
    `  "slug": ${q(licenseConfig.slug)},`,
    `  "apiBase": ${q(licenseConfig.apiBase || '')},`,
    `  "checkSalt": ${q(licenseConfig.checkSalt)},`,
    `  "hwidSalt": ${q(licenseConfig.hwidSalt || '')},`,
    `  "publicKey": ${q(licenseConfig.publicKey || '')},`,
    `  "profile": ${q(profile)},`,
    '}',
    '',
  ].join('\n');

  const gate = String.raw`package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func ffDeny() {
	os.Stderr.WriteString("license check failed\n")
	os.Exit(3)
}

func ffPrecheck(key string) bool {
	k := strings.TrimSpace(strings.ToUpper(key))
	parts := strings.Split(k, "-")
	if len(parts) < 3 {
		return false
	}
	chk := parts[len(parts)-1]
	body := parts[len(parts)-2]
	prefix := strings.Join(parts[:len(parts)-2], "-")
	if len(body) != 16 || len(prefix) < 1 || len(prefix) > 32 {
		return false
	}
	salt, err := hex.DecodeString(ffCfg["checkSalt"])
	if err != nil || len(salt) < 8 {
		return false
	}
	var domain string
	var n int
	switch len(chk) {
	case 16:
		domain = "FF1|keycheck2|" + prefix + "|" + body
		n = 16
	case 8:
		domain = "FF1|keycheck|" + prefix + "|" + body
		n = 8
	default:
		return false
	}
	if _, err := hex.DecodeString(chk); err != nil {
		return false
	}
	mac := hmac.New(sha256.New, salt)
	mac.Write([]byte(domain))
	expect := strings.ToUpper(hex.EncodeToString(mac.Sum(nil)))[:n]
	return hmac.Equal([]byte(expect), []byte(strings.ToUpper(chk)))
}

func ffHwid() string {
	h := sha256.New()
	hn, _ := os.Hostname()
	h.Write([]byte(hn))
	h.Write([]byte{0})
	h.Write([]byte(os.Getenv("USER")))
	h.Write([]byte{0})
	if b, err := os.ReadFile("/etc/machine-id"); err == nil {
		h.Write(b)
	} else if b, err := os.ReadFile(filepath.Join(os.Getenv("HOME"), ".foxforge-hwid")); err == nil {
		h.Write(b)
	}
	return hex.EncodeToString(h.Sum(nil))
}

func ffOnline(key, hwid string) bool {
	api := strings.TrimRight(ffCfg["apiBase"], "/")
	if api == "" {
		return true // no server configured → offline layers only (profile decides)
	}
	body, _ := json.Marshal(map[string]string{"slug": ffCfg["slug"], "key": key, "hwid": hwid})
	client := &http.Client{Timeout: 4 * time.Second}
	res, err := client.Post(api+"/api/v1/validate", "application/json", strings.NewReader(string(body)))
	if err != nil {
		return false
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 8192))
	var out map[string]interface{}
	if json.Unmarshal(raw, &out) != nil {
		return false
	}
	v, ok := out["valid"].(bool)
	return ok && v
}
	return out.Valid
}

func init() {
	key := os.Getenv("FOXFORGE_LICENSE_KEY")
	if key == "" {
		if b, err := os.ReadFile(".foxforge-key"); err == nil {
			key = strings.TrimSpace(string(b))
		}
	}
	if key == "" || !ffPrecheck(key) {
		ffDeny()
	}
	if ffCfg["profile"] != "lite" && ffCfg["apiBase"] != "" {
		if !ffOnline(key, ffHwid()) {
			ffDeny()
		}
	}
}
`;
  return {
    'go.mod': `module foxforge_build\n\ngo 1.21\n`,
    'ff_config.go': cfgGo,
    'ff_license.go': gate,
    [entryFileName]: null, // placeholder — actual entry copied from disk
  };
}

/**
 * @param {{entry:string, out:string, profile?:string, licenseConfig:object}} args
 */
export async function protect({ entry, out, profile = 'standard', licenseConfig }) {
  const t0 = Date.now();
  if (!licenseConfig || licenseConfig.v !== 1) throw new Error('licenseConfig invalid (v:1 required)');
  for (const k of REQUIRED_CFG) {
    if (licenseConfig[k] === undefined || licenseConfig[k] === null || licenseConfig[k] === '') {
      if (k === 'apiBase') continue; // optional for offline-only profiles
      throw new Error(`licenseConfig missing ${k}`);
    }
  }
  if (!['lite', 'standard', 'extreme'].includes(profile)) throw new Error('profile must be lite|standard|extreme');
  if (!hasGo()) throw toolchainError('go');

  const src = fs.readFileSync(entry, 'utf8');
  if (!/func\s+main\s*\(/.test(src)) throw new Error('entry must contain func main()');
  const entryName = path.basename(entry);
  if (!entryName.endsWith('.go')) throw new Error('entry must be a .go file');

  fs.mkdirSync(out, { recursive: true });
  const sources = renderSources(licenseConfig, profile, entryName);
  delete sources[entryName];
  for (const [name, content] of Object.entries(sources)) {
    fs.writeFileSync(path.join(out, name), content);
  }
  fs.writeFileSync(path.join(out, entryName), src);

  const binName = path.basename(entryName, '.go') + (process.platform === 'win32' ? '.exe' : '');
  const binPath = path.join(out, binName);
  const useGarble = profile === 'extreme' && hasGarble();
  const args = useGarble
    ? ['garble', '-literals', '-tiny', '-ldflags', '-s -w', 'build', '-trimpath', '-o', binPath, '.']
    : ['go', 'build', '-trimpath', '-ldflags', '-s -w', '-o', binPath, '.'];
  const r = spawnSync(args[0], args.slice(1), { cwd: out, encoding: 'utf8', timeout: 120_000 });
  if (r.status !== 0) {
    const e = new Error(`go build failed: ${(r.stderr || r.stdout || '').slice(0, 2000)}`);
    e.code = 'BUILD_FAILED';
    throw e;
  }
  return {
    out: binPath,
    profile,
    toolchain: useGarble ? 'garble' : 'go',
    stripped: true,
    ms: Date.now() - t0,
    files: [path.basename(entryName), 'ff_license.go', 'ff_config.go', 'go.mod', binName],
  };
}

export default { protect, hasGo, hasGarble, renderSources };
