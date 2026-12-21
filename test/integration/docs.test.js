/**
 * Public docs — GitHub Pages (Starlight, source: docs-site/,
 * workflow: .github/workflows/pages.yml, URL:
 * https://nggkhaiz.github.io/RavenHub-License-System/).
 *
 * Contract: the server answers /docs (and subpaths) with a 302 to the
 * Pages site, landing/panel keep linking /docs/, and the markdown source
 * documents the real API surface with no internals leaked. The content
 * contract reads source markdown directly — github.io is outside the
 * sandbox fetch allowlist, so the live Pages site is not fetched here.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DOCS_SRC = path.join(ROOT, 'docs-site', 'src', 'content', 'docs');
const PAGES = 'https://nggkhaiz.github.io/RavenHub-License-System';

describe('public docs → GitHub Pages redirect', () => {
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
    const res = await fetch(`${base}${p}`, { redirect: 'manual' });
    return { res, body: await res.text() };
  };

  test('GET /docs → 302 to the Pages home; nosniff kept, no CSP leaked', async () => {
    const { res } = await get('/docs');
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `${PAGES}/`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    // the redirect must not carry this origin's CSP onto the Pages document
    assert.equal(res.headers.get('content-security-policy'), null);
  });

  test('sub-paths redirect with the suffix preserved', async () => {
    for (const sub of ['api/', 'protocol/', 'errors/', 'sdk/', 'security/']) {
      const { res } = await get(`/docs/${sub}`);
      assert.equal(res.status, 302, sub);
      assert.equal(res.headers.get('location'), `${PAGES}/${sub}`, sub);
    }
    const { res } = await get('/docs');
    assert.equal(res.headers.get('location'), `${PAGES}/`);
  });

  test('landing page still links into /docs/', async () => {
    const { body } = await get('/');
    const links = body.match(/href="\/docs\/?"/g) || [];
    assert.ok(links.length >= 1, 'landing must link to /docs/');
  });

  test('docs source documents the real API surface', () => {
    const api = fs.readFileSync(path.join(DOCS_SRC, 'api.md'), 'utf8');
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
      assert.ok(api.includes(endpoint), `api.md must document ${endpoint}`);
    }
    const home = fs.readFileSync(path.join(DOCS_SRC, 'index.md'), 'utf8');
    assert.match(home, /ff1|FF1/i, 'protocol named on home');
    assert.match(home, /foxforge protect/, 'CLI quickstart on home');
  });

  test('no internals leaked in any docs source page', () => {
    const leaks = ['/server/src', 'foxforge.db', '.ffmaster', 'sessionPepper', 'process.env'];
    const pages = fs.readdirSync(DOCS_SRC).filter((f) => f.endsWith('.md'));
    assert.ok(pages.length >= 6, `expected ≥6 source pages, got ${pages.length}`);
    for (const page of pages) {
      const text = fs.readFileSync(path.join(DOCS_SRC, page), 'utf8');
      for (const leak of leaks) {
        assert.ok(!text.includes(leak), `${page} must not mention ${leak}`);
      }
    }
  });

  test('Pages workflow + Starlight scaffold present', () => {
    const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'pages.yml'), 'utf8');
    assert.match(wf, /upload-pages-artifact/, 'artifact upload step');
    assert.match(wf, /deploy-pages/, 'deploy step');
    const astro = fs.readFileSync(path.join(ROOT, 'docs-site', 'astro.config.mjs'), 'utf8');
    assert.ok(astro.includes("base: '/RavenHub-License-System'"), 'base path pinned to repo name');
    assert.ok(astro.includes("site: 'https://nggkhaiz.github.io'"), 'site pinned to Pages host');
  });
});

describe('docs: SETUP, DESIGN & module READMEs', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  test('docs/SETUP.md exists and covers the full first-run path', () => {
    const t = read(path.join('docs', 'SETUP.md'));
    for (const marker of [
      'npm install',
      'npm ci',
      'npm start',
      'npm run protect',
      'npm test',
      '/panel/',
      '.env.example',
      'docker compose',
      'render.yaml',
    ]) {
      assert.ok(t.includes(marker), `SETUP must mention ${marker}`);
    }
    // no accidental leaks of internal paths/secrets in the setup guide
    for (const leak of ['/server/src', 'foxforge.db', '.ffmaster', 'sessionPepper', 'process.env']) {
      assert.ok(!t.includes(leak), `SETUP must not mention ${leak}`);
    }
  });

  test('docs/DESIGN.md exists and pins the real design tokens', () => {
    const t = read(path.join('docs', 'DESIGN.md'));
    for (const token of ['--m-mauve', '#cba6f7', '--m-peach', '#fab387', '--m-red', '#f38ba8', 'Catppuccin Mocha']) {
      assert.ok(t.includes(token), `DESIGN must pin ${token}`);
    }
  });

  test('every module ships a README with a top-level heading', () => {
    const modules = [
      'server', 'server-go', 'bot', 'panel', 'studio', 'ios', 'docs-site', 'ascii',
      'packages/core', 'packages/engines', 'packages/sdk-node', 'packages/sdk-lua', 'packages/cli',
    ];
    for (const m of modules) {
      const t = read(path.join(m, 'README.md'));
      assert.ok(t.startsWith('# '), `${m}/README.md must start with a heading`);
      assert.ok(t.length > 400, `${m}/README.md looks too thin (${t.length} bytes)`);
    }
  });

  test('root README links the setup guide and the docs index', () => {
    const t = read('README.md');
    assert.ok(t.includes('docs/SETUP.md'), 'README links SETUP');
    assert.ok(t.includes('docs/DESIGN.md'), 'README links DESIGN');
    assert.ok(t.includes('Tài liệu'), 'README has a docs section');
  });
});
