/**
 * Public landing page at `/` (CEO-marketing site).
 * Contract: serves static landing (no inline style/script → CSP-safe),
 * real product copy + meta for SEO, links into the panel, and never leaks
 * internals. `/panel/` keeps working.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('public landing at /', () => {
  let server, base, tmp;
  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-landing-'));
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

  test('GET / → 200 HTML landing with brand + panel entry point', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    const html = await res.text();
    assert.match(html, /<html lang="en"/);
    assert.match(html, /FOXFORGE/);
    assert.match(html, /href="\/panel\/"/, 'CTA into the control panel');
  });

  test('CSP-compliant: no inline <style>/<script>, external stylesheet served', async () => {
    const res = await fetch(`${base}/`);
    const csp = res.headers.get('content-security-policy');
    assert.ok(csp, 'CSP header present on landing');
    assert.doesNotMatch(csp, /unsafe-inline/, 'style-src must not allow unsafe-inline');
    const html = await res.text();
    assert.doesNotMatch(html, /<style[\s>]/, 'no inline styles');
    assert.doesNotMatch(html, /<script[\s>]/, 'landing ships zero JS');
    const cssHref = (html.match(/href="(\/[^"]+\.css)"/) || [])[1];
    assert.ok(cssHref, 'external stylesheet referenced');
    const css = await fetch(`${base}${cssHref}`);
    assert.equal(css.status, 200, 'stylesheet served');
    assert.match(css.headers.get('content-type') || '', /text\/css/);
  });

  test('SEO meta present, internals never leaked', async () => {
    const html = await (await fetch(`${base}/`)).text();
    assert.match(html, /<meta name="description" content="[^"]{40,}"/);
    assert.match(html, /<meta property="og:title"/);
    assert.match(html, /<meta property="og:image" content="\/panel\/assets\/og-foxforge.png"/);
    assert.match(html, /<title>[^<]*FOXFORGE[^<]*<\/title>/);
    for (const leak of ['/server/src', 'foxforge.db', '.ffmaster', 'DATA_DIR', 'process.env']) {
      assert.ok(!html.includes(leak), `landing must not mention ${leak}`);
    }
  });

  test('security headers on / (same family as panel)', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  test('/panel/ still serves the control panel', async () => {
    const res = await fetch(`${base}/panel/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /FoxForge/);
  });
});
