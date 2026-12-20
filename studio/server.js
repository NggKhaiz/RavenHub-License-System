/**
 * FoxForge Local Studio — localhost obfuscation workbench.
 *
 * Security model (source NEVER leaves this machine):
 *  - binds 127.0.0.1 exclusively (never0.0.0.0, not configurable)
 *  - rejects any request whose peer address is not loopback (defense in
 *    depth behind the bind), and any cross-origin browser request
 *  - no telemetry, no outbound calls, no disk persistence of sources:
 *    the request body is processed in memory and discarded
 *  - strict CSP + no-store on every response
 *  - zero npm dependencies (node:http only) — nothing to audit, nothing
 *    to patch
 *
 * Run: npm run studio   →   http://127.0.0.1:7331
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { protect } from '../packages/engines/lua/src/protect.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const MAX_SOURCE = 1024 * 1024; //1 MB — keeps protect responsive in-process
const PROFILES = new Set(['lite', 'standard', 'max']);

/**
 * UI assets: read from disk in normal mode; the single-file bundle
 * (npm run studio:bundle → dist/foxforge-studio.mjs) injects them via
 * `globalThis.__FF_STUDIO_ASSETS__` so the whole studio ships as ONE
 * zero-dependency file for "one file auto-run" free hosts.
 */
const EMBEDDED = globalThis.__FF_STUDIO_ASSETS__ || null;
function loadAsset(name) {
  if (EMBEDDED) return Buffer.from(EMBEDDED[name], 'utf8');
  return fs.readFileSync(path.join(DIR, name));
}

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
};

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isLoopback(addr) {
  return LOOPBACK.has(addr);
}

function isLocalOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser client (curl from this machine)
  try {
    const u = new URL(origin);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

function send(res, status, body, headers = HEADERS) {
  res.writeHead(status, headers);
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('payload too large'), { code: 'E_TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseSeed(v) {
  if (v === undefined || v === null || v === '') return (Math.random() * 0x3fffffff) | 0;
  const n = typeof v === 'number' ? v : parseInt(String(v), 10);
  if (!Number.isFinite(n)) return null;
  return Math.abs(Math.trunc(n)) & 0x3fffffff;
}

/**
 * @param {{port?: number}} [opts]
 * @returns {Promise<{server: import('node:http').Server, port: number, close: () => Promise<void>}>}
 */
export function createStudio(opts = {}) {
  const server = http.createServer(async (req, res) => {
    // ── loopback + origin gates ──
    if (!isLoopback(req.socket.remoteAddress)) {
      send(res, 403, JSON.stringify({ error: 'loopback only' }));
      return;
    }
    if (!isLocalOrigin(req)) {
      send(res, 403, JSON.stringify({ error: 'cross-origin request refused' }));
      return;
    }

    const url = new URL(req.url, 'http://127.0.0.1');

    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = loadAsset('index.html');
        send(res, 200, html, { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/app.js') {
        const js = loadAsset('app.js');
        send(res, 200, js, { ...HEADERS, 'Content-Type': 'text/javascript; charset=utf-8' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/style.css') {
        const css = loadAsset('style.css');
        send(res, 200, css, { ...HEADERS, 'Content-Type': 'text/css; charset=utf-8' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        send(res, 200, JSON.stringify({ ok: true, local: true }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/protect') {
        const raw = await readBody(req, MAX_SOURCE + 4096);
        let payload;
        try {
          payload = JSON.parse(raw.toString('utf8'));
        } catch {
          send(res, 400, JSON.stringify({ error: 'invalid JSON' }));
          return;
        }
        const source = payload.source;
        if (typeof source !== 'string' || !source.length) {
          send(res, 400, JSON.stringify({ error: 'source (string) required' }));
          return;
        }
        if (Buffer.byteLength(source, 'utf8') > MAX_SOURCE) {
          send(res, 413, JSON.stringify({ error: `source exceeds1 MB (local studio cap)` }));
          return;
        }
        const profile = PROFILES.has(payload.profile) ? payload.profile : 'standard';
        const seed = parseSeed(payload.seed);
        if (seed === null) {
          send(res, 400, JSON.stringify({ error: 'seed must be an integer' }));
          return;
        }
        // processed in memory only — never logged, never written to disk
        const { code, stats } = protect(source, { seed, profile, buildId: 'studio' });
        send(res, 200, JSON.stringify({ code, stats }));
        return;
      }

      send(res, 404, JSON.stringify({ error: 'not found' }));
    } catch (e) {
      // details go to LOCAL stderr only — never echoed to the response
      // (no stack/message leakage; the client only needs the status)
      process.stderr.write(`[studio] ${String((e && e.stack) || e).slice(0, 2000)}\n`);
      send(res, 500, JSON.stringify({ error: 'internal error (see local terminal)' }));
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    // EXCLUSIVE loopback bind — the source has no other way out
    server.listen(opts.port ?? Number(process.env.STUDIO_PORT || 7331), '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

// CLI entry (npm run studio)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createStudio()
    .then(({ port }) => {
      process.stdout.write(
        `FoxForge Local Studio → http://127.0.0.1:${port}\n`
        + 'Loopback only. Source code never leaves this machine.\n',
      );
    })
    .catch((e) => {
      process.stderr.write(`studio failed to start: ${e.message}\n`);
      process.exit(1);
    });
}
