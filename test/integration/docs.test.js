/**
 * Public docs site at /docs (Read mode): API reference + guides.
 * Contract: serves static docs (CSP-safe, no inline style/script), real
 * endpoint documentation matching the mounted routes, no internals leaked,
 * links into panel and GitHub. /docs assets served.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('public docs at /docs', () => {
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

  test('GET /docs → 200 HTML with title and nav', async () => {
    const res = await fetch(`${base}/docs`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    const html = await res.text();
    assert.match(html, /<html lang="en"/);
    assert.match(html, /<title>[^<]*FOXFORGE[^<]*Docs[^<]*<\/title>/i);
    assert.match(html, /href="#api"/, 'API section anchor');
    assert.match(html, /href="\/panel\/"/, 'link into the panel');
  });

  test('CSP-compliant: no inline style/script, external stylesheet served', async () => {
    const res = await fetch(`${base}/docs`);
    assert.ok(res.headers.get('content-security-policy'), 'CSP present');
    const html = await res.text();
    assert.doesNotMatch(html, /<style[\s>]/, 'no inline styles');
    assert.doesNotMatch(html, /<script[\s>]/, 'zero JS');
    const cssHref = (html.match(/href="([^"]+\.css)"/) || [])[1];
    assert.ok(cssHref, 'external stylesheet referenced');
    // href may be relative to /docs/ (resolver-friendly) or absolute
    const cssUrl = cssHref.startsWith('/') ? `${base}${cssHref}` : new URL(cssHref, `${base}/docs/`).href;
    const css = await fetch(cssUrl);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type') || '', /text\/css/);
  });

  test('documents the real API surface (validate + admin + CRM)', async () => {
    const html = await (await fetch(`${base}/docs`)).text();
    // content contract: check rendered text, not markup adjacency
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
    assert.match(text, /ff1|FF1/, 'protocol named');
    assert.match(text, /foxforge protect/, 'CLI quickstart');
  });

  test('no internals leaked, security headers on /docs', async () => {
    const res = await fetch(`${base}/docs`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const html = await res.text();
    for (const leak of ['/server/src', 'foxforge.db', '.ffmaster', 'sessionPepper', 'process.env']) {
      assert.ok(!html.includes(leak), `docs must not mention ${leak}`);
    }
  });

  test('/docs/ trailing slash works too', async () => {
    const res = await fetch(`${base}/docs/`);
    assert.equal(res.status, 200);
  });
});
