/**
 * MkDocs Material emits small inline bootstrap scripts (scope helpers,
 * palette init, hash fix). Our CSP is script-src 'self', so externalize
 * them: each inline executable <script> becomes a file under
 * assets/javascripts/inline-*.js with a document-relative src, preserving
 * execution order. JSON data blocks (<script type="application/json">)
 * are not executable and stay inline (CSP does not block them).
 * Run after every `mkdocs build`:  node scripts/docs-postbuild.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SITE = path.join(ROOT, 'docs-build');
const OUT_DIR = path.join(SITE, 'assets', 'javascripts');

const htmlFiles = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.html')) htmlFiles.push(p);
  }
})(SITE);

const cache = new Map(); // contentHash -> filename
let replaced = 0;

for (const file of htmlFiles) {
  let html = fs.readFileSync(file, 'utf8');
  const next = html.replace(
    /<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/g,
    (full, attrs, body) => {
      if (/type\s*=\s*["']application\/json["']/.test(attrs)) return full; // data block, not executable
      if (!body.trim()) return full;
      const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 16);
      let name = cache.get(hash);
      if (!name) {
        name = `inline-${hash}.js`;
        fs.writeFileSync(path.join(OUT_DIR, name), body);
        cache.set(hash, name);
      }
      const rel = path.relative(path.dirname(file), path.join(OUT_DIR, name)).split(path.sep).join('/');
      replaced++;
      return `<script src="${rel}" data-externalized="docs-postbuild"></script>`;
    },
  );
  if (next !== html) fs.writeFileSync(file, next);
}
console.log(`[docs-postbuild] externalized ${replaced} inline script(s) across ${htmlFiles.length} page(s), ${cache.size} unique file(s).`);
