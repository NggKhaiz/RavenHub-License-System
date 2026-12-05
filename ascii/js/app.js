/* app.js — REIGN studio page: hero renderer, dock controls, showcases */

import { CHARSETS, CHARSET_KEYS, THEMES, THEME_KEYS, textToSource } from './core.js';
import { AsciiGPU } from './gpu.js';
import { AsciiCanvas2D } from './canvas2d.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const MODES = {
  poster:   { source: 'poster-band',                 theme: 'poster',   charset: 'whaleCode', procedural: null },
  halftone: { source: 'assets/ref-clouds.png',       theme: 'halftone', charset: 'blocks',    procedural: null },
  bridge:   { source: 'assets/ref-bridge.png',       theme: 'halftone', charset: 'blocks',    procedural: null },
  plasma:   { source: null,                          theme: 'deepsea',  charset: 'rampFine',  procedural: 1 },
  matrix:   { source: null,                          theme: 'matrix',   charset: 'matrix',    procedural: 2 },
  text:     { source: 'text',                        theme: 'poster',   charset: 'whaleCode', procedural: null },
};

let renderer = null;
let mode = 'poster';
const imgCache = new Map();

async function loadImage(src) {
  if (imgCache.has(src)) return imgCache.get(src);
  const img = new Image();
  img.src = src;
  await img.decode();
  imgCache.set(src, img);
  return img;
}

async function createRenderer(canvas) {
  if (await AsciiGPU.supported()) {
    try {
      const gpu = new AsciiGPU(canvas);
      await gpu.init();
      console.info('[reign] WebGPU renderer online');
      return gpu;
    } catch (e) {
      console.warn('[reign] WebGPU init failed, Canvas2D fallback:', e);
    }
  }
  const c2d = new AsciiCanvas2D(canvas);
  console.info('[reign] Canvas2D fallback online');
  return c2d;
}

/* crop the whale band out of the poster (its own baked-in caption text is
 * replaced by the HTML overlay — no duplicate lettering) */
let posterBand = null;
async function loadPosterBand() {
  if (posterBand) return posterBand;
  const img = await loadImage('assets/ref-whale-poster.png');
  const w = img.width, h = img.height;
  const sy = Math.round(h * 0.30), sh = Math.round(h * 0.47);
  const c = document.createElement('canvas');
  c.width = w; c.height = sh;
  c.getContext('2d').drawImage(img, 0, sy, w, sh, 0, 0, w, sh);
  posterBand = c;
  return c;
}

async function applyMode(m, { keepTheme = false, keepCharset = false } = {}) {
  mode = m;
  const cfg = MODES[m];
  const themeKey = keepTheme ? $('#theme-select').value : cfg.theme;
  const csKey = keepCharset ? $('#charset-select').value : cfg.charset;
  const theme = THEMES[themeKey];

  renderer.setTheme(theme);
  renderer.setCharset(csKey, CHARSETS[csKey]);
  renderer.setInvert(theme.invert);
  $('#theme-select').value = themeKey;
  $('#charset-select').value = csKey;

  if (cfg.procedural !== null && cfg.procedural !== undefined) {
    await renderer.setSource({ procedural: cfg.procedural });
  } else if (cfg.source === 'text') {
    const v = $('#text-input').value || 'TO REIGN';
    await renderer.setSource({ el: makeTextCanvas(v) });
  } else if (cfg.source === 'poster-band') {
    await renderer.setSource({ el: await loadPosterBand() });
  } else {
    const img = await loadImage(cfg.source);
    await renderer.setSource({ el: img });
  }

  $('#dock-input').classList.toggle('on', m === 'text');
  $$('.chip[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
}

const makeTextCanvas = (text) => textToSource(text || 'TO REIGN');

async function init() {
  const canvas = $('#hero-canvas');
  renderer = await createRenderer(canvas);

  // dock selects
  const ts = $('#theme-select');
  ts.innerHTML = THEME_KEYS.map(k => `<option value="${k}">${THEMES[k].label}</option>`).join('');
  const cs = $('#charset-select');
  cs.innerHTML = CHARSET_KEYS.map(k => `<option value="${k}">${k}</option>`).join('');

  await applyMode('poster');

  // mode chips
  $$('.chip[data-mode]').forEach(btn => {
    btn.addEventListener('click', () => applyMode(btn.dataset.mode));
  });
  ts.addEventListener('change', async () => {
    const theme = THEMES[ts.value];
    renderer.setTheme(theme);
    renderer.setInvert(theme.invert);
  });
  cs.addEventListener('change', () => {
    renderer.setCharset(cs.value, CHARSETS[cs.value]);
  });
  let textTimer = 0;
  $('#text-input').addEventListener('input', e => {
    clearTimeout(textTimer);
    textTimer = setTimeout(async () => {
      if (mode === 'text') {
        await renderer.setSource({ el: makeTextCanvas(e.target.value || 'TO REIGN') });
      }
    }, 160);
  });

  // mouse → cell coords (matches renderer cell math: cellPx=12, dpr≤2)
  const hero = $('.hero');
  hero.addEventListener('pointermove', e => {
    if (!renderer) return;
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cell = Math.max(6, Math.round(12 * dpr));
    const x = Math.floor(((e.clientX - r.left) * dpr) / cell);
    const y = Math.floor(((e.clientY - r.top) * dpr) / cell);
    renderer.setMouse([x, y], 0.34);
  });
  hero.addEventListener('pointerleave', () => renderer.setMouse([-999, -999], 0));

  // pause when tab hidden
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) renderer.stop();
    else renderer.start();
  });
  renderer.start();

  buildCharsetGrid();
  buildSwatches();
  buildRefList();
}

/* ── showcase builders ─────────────────────────────────────────────── */
function buildCharsetGrid() {
  const show = ['ramp', 'rampFine', 'blocks', 'hex', 'whaleCode', 'katakana', 'matrix', 'braille', 'runes', 'binary'];
  $('#charset-grid').innerHTML = show.filter(k => CHARSETS[k]).map(k => `
    <div class="charset-cell">
      <div class="name">${k}</div>
      <div class="chars">${escapeHtml(CHARSETS[k])}</div>
    </div>`).join('');
}

function buildSwatches() {
  $('#theme-swatches').innerHTML = THEME_KEYS.map(k => {
    const t = THEMES[k];
    return `<div class="swatch" title="${t.label}">
      <div class="bar">
        <i style="background:${t.bg}"></i>
        <i style="background:${t.fg}"></i>
        <i style="background:${t.glow}"></i>
        <i style="background:${t.accent}"></i>
      </div>
      <div class="meta">${t.label}</div>
    </div>`;
  }).join('');
}

const FOUND_TOOLS = [
  ['8.4k★', 'vietnh1009/ASCII-generator', 'image→text & image→image & video→video, huge style matrix'],
  ['4.3k★', 'ChrisBuilds/terminaltexteffects', 'Python engine for cinematic terminal text effects'],
  ['3.6k★', 'TheZoraiz/ascii-image-converter', 'cross-platform CLI image→ascii (Rust)'],
  ['1.7k★', 'IonicaBizau/image-to-ascii', 'Node module + CLI, chained image processing'],
  ['1.1k★', 'cslarsen/jp2a', 'classic C jpg→ascii with libcaca coloring'],
  ['981★', 'qeesung/image2ascii', 'PHP,8 rendering styles, terminal & image out'],
  ['955★', 'hit9/img2txt', 'Go, color→ANSI/HTML, fast batch'],
  ['527★', 'oxidecomputer/mitos', 'brand-asset ascii generator (banners/logos)'],
  ['394★', 'LachlanArthur/Braille-ASCII-Art', '2×4 braille density — best detail-per-pixel'],
  ['274★', 'stong/gradscii-art', 'ML-graded char selection (gorgeous gradients)'],
  ['175★', 'JuliaPoo/AsciiArtist', 'edge detection + adaptive char choice'],
  ['13★', 'SiddDevZ/horizon', 'WebGL2 black-hole ASCII raytracer — live-effectinspiration'],
];

function buildRefList() {
  $('#ref-list').innerHTML = FOUND_TOOLS.map(([stars, name, desc]) => `
    <li>
      <span class="stars">${stars}</span>
      <a href="https://github.com/${name}" target="_blank" rel="noopener"><strong>${name}</strong></a>
      <span class="desc">${desc}</span>
    </li>`).join('');
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

init().catch(e => console.error('[reign] init failed', e));
