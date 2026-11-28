/**
 * Public docs at /docs — MkDocs Material build (source: site-docs/,
 * output: docs-build/, rebuild via `npm run docs:build`).
 * Contract: serves static docs (CSP-safe: no executable inline scripts or
 * styles; JSON data blocks allowed), documents the real API surface,
 * no internals leaked, links into panel and GitHub. Multi-page site.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('public docs at /docs (MkDocs Material)', () => {
  let server, base, tmp;
  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-docs-'));
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'x.db');
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    const ctx = await createApp(loadConfig({ withIdentity: true }));
    await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH']) delete process.env[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const get = async (p) => {
    const res = await fetch(`${base}${p}`);
    return { res, html: await res.text() };
  };

  test('GET /docs → 200 HTML, brand title, nav + panel link', async () => {
    const { res, html } = await get('/docs');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    assert.match(html, /<html lang="en"/);
    assert.match(html, /<title>[^<]*FOXFORGE[^<]*Docs[^<]*<\/title>/i);
    assert.match(html, /href="api\/"/, 'nav link into the API reference');
    assert.match(html, /href="\/panel\/"/, 'link into the panel');
  });

  test('CSP-safe: no executable inline scripts, no inline styles, assets served', async () => {
    const { res, html } = await get('/docs');
    assert.ok(res.headers.get('content-security-policy'), 'CSP present');
    assert.doesNotMatch(html, /<style[\s>]/, 'no inline styles');
    // every executable script tag must carry src; JSON data blocks are inert
    const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
    assert.ok(scripts.length > 0, 'Material bundle present');
    for (const [, attrs] of scripts) {
      const hasSrc = /\ssrc\s*=/.test(attrs);
      const isData = /type\s*=\s*["']application\/json["']/.test(attrs);
      assert.ok(hasSrc || isData, `inline executable script not allowed: <script${attrs}>`);
    }
    const cssHref = (html.match(/href="([^"]+\.css)"/) || [])[1];
    assert.ok(cssHref, 'external stylesheet referenced');
    const cssUrl = cssHref.startsWith('/') ? `${base}${cssHref}` : new URL(cssHref, `${base}/docs/`).href;
    const css = await fetch(cssUrl);
    assert.equal(css.status, 200, 'stylesheet served');
    assert.match(css.headers.get('content-type') || '', /text\/css/);
    const bundle = scripts.find(([, a]) => /\ssrc\s*=/.test(a) && a.includes('bundle'));
    assert.ok(bundle, 'Material JS bundle referenced');
    const jsUrl = new URL(bundle[1].match(/src="([^"]+)"/)[1], `${base}/docs/`).href;
    assert.equal((await fetch(jsUrl)).status, 200, 'bundle served');
  });

  test('documents the real API surface on /docs/api/', async () => {
    const { html } = await get('/docs/api/');
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    for (const endpoint of [
      'POST /api/v1/validate',
      'POST /api/v1/handshake/init',
      'POST /api/v1/handshake/verify',
      'GET /api/v1/public-key/:slug',
      'POST /api/auth/login',
      'POST /api/keys/generate',
      'GET /api/ceo',
      'POST /api/customers',
    ]) {
      assert.ok(text.includes(endpoint), `docs must document ${endpoint}`);
    }
    const home = (await get('/docs')).html;
    const homeText = home.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.match(homeText, /ff1|FF1/i, 'protocol named on home');
    assert.match(homeText, /foxforge protect/, 'CLI quickstart on home');
  });

  test('no internals leaked; security headers present', async () => {
    for (const page of ['/docs', '/docs/api/', '/docs/security/']) {
      const { res, html } = await get(page);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', page);
      for (const leak of ['/server/src', 'foxforge.db', '.ffmaster', 'sessionPepper', 'process.env']) {
        assert.ok(!html.includes(leak), `${page} must not mention ${leak}`);
      }
    }
  });

  test('/docs/ trailing slash and sub-pages resolve', async () => {
    assert.equal((await fetch(`${base}/docs/`)).status, 200);
    assert.equal((await fetch(`${base}/docs/protocol/`)).status, 200);
    assert.equal((await fetch(`${base}/docs/errors/`)).status, 200);
  });
});
