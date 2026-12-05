/* tools.js — REIGN generators: image → ASCII, PFP, type banner.
 * Wired by <body data-tool="generator|pfp|banner">. All client-side. */

import {
  CHARSETS, CHARSET_KEYS, THEMES, THEME_KEYS,
  imageToGrid, gridToText, gridToAnsi, gridToPng,
  textToSource, download, clamp, luminance, hexToRgb,
} from '../js/core.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const tool = document.body.dataset.tool;

/* ── shared state ───────────────────────────────────────────────────── */
const state = {
  img: null,
  fileName: '',
  charset: 'ramp',
  theme: 'deepsea',
  dither: 'none',
  cols: 120,
  cell: 12,
  invert: false,
  sourceColor: true,
  // pfp
  scale: 1.0, ox: 0, oy: 0, ring: 8, pfpGrid: 64,
  // banner
  text: 'REIGN',
};

/* ── controls ───────────────────────────────────────────────────────── */
function fillSelects() {
  const cs = $('#charset');
  if (cs) cs.innerHTML = CHARSET_KEYS.map(k => `<option value="${k}">${k}</option>`).join('');
  const th = $('#theme');
  if (th) th.innerHTML = THEME_KEYS.map(k => `<option value="${k}">${THEMES[k].label}</option>`).join('');
  const di = $('#dither');
  if (di) di.innerHTML = ['none', 'bayer', 'atkinson', 'floyd']
    .map(k => `<option value="${k}">${k}</option>`).join('');
}

function bindInputs() {
  const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };

  on('#charset', 'change', e => { state.charset = e.target.value; render(); });
  on('#theme', 'change', e => { state.theme = e.target.value; render(); });
  on('#dither', 'change', e => { state.dither = e.target.value; render(); });

  on('#cols', 'input', e => {
    state.cols = +e.target.value;
    const v = $('#cols-val'); if (v) v.textContent = state.cols;
    render();
  });
  on('#cell', 'input', e => {
    state.cell = +e.target.value;
    const v = $('#cell-val'); if (v) v.textContent = state.cell;
    render();
  });
  on('#invert', 'change', e => { state.invert = e.target.checked; render(); });
  on('#srccolor', 'change', e => { state.sourceColor = e.target.checked; render(); });

  on('#scale', 'input', e => {
    state.scale = +e.target.value;
    const v = $('#scale-val'); if (v) v.textContent = state.scale.toFixed(2) + '×';
    render();
  });
  on('#ring', 'input', e => {
    state.ring = +e.target.value;
    const v = $('#ring-val'); if (v) v.textContent = state.ring;
    render();
  });
  on('#pfp-grid', 'input', e => {
    state.pfpGrid = +e.target.value;
    const v = $('#pfp-grid-val'); if (v) v.textContent = state.pfpGrid;
    render();
  });

  on('#banner-text', 'input', e => { state.text = e.target.value; render(); });

  on('#copy-txt', 'click', async () => {
    const t = currentText();
    try { await navigator.clipboard.writeText(t); flash('copied ✓'); }
    catch { download('ascii.txt', t); flash('clipboard blocked — saved file'); }
  });
  on('#dl-txt', 'click', () => download(`${nameOf()}.txt`, currentText()));
  on('#dl-ansi', 'click', () => download(`${nameOf()}.ansi.txt`, currentAnsi(), 'text/plain'));
  on('#dl-png', 'click', () => {
    const c = currentCanvas();
    c.toBlob(b => download(`${nameOf()}.png`, b, 'image/png'));
  });

  on('#view-text', 'click', () => setView('text'));
  on('#view-render', 'click', () => setView('render'));
}

let view = 'render';
function setView(v) {
  view = v;
  $('#view-text')?.setAttribute('aria-pressed', String(v === 'text'));
  $('#view-render')?.setAttribute('aria-pressed', String(v === 'render'));
  render();
}

function nameOf() {
  const base = state.fileName.replace(/\.[^.]+$/, '') || (tool === 'banner' ? 'banner' : tool);
  return `reign-${base}-${state.charset}`;
}

function flash(msg) {
  const el = $('#flash');
  if (!el) return;
  el.textContent = msg;
  el.style.opacity = 1;
  setTimeout(() => { el.style.opacity = 0; }, 1600);
}

/* ── image loading (drop + file input) ──────────────────────────────── */
function bindDrop() {
  const drop = $('#drop');
  const file = $('#file');
  if (!drop) return;
  const take = f => {
    if (!f || !f.type.startsWith('image/')) { flash('images only'); return; }
    state.fileName = f.name;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => { state.img = img; URL.revokeObjectURL(url); render(); flash('loaded ✓'); };
    img.src = url;
  };
  drop.addEventListener('click', () => file?.click());
  file?.addEventListener('change', e => take(e.target.files[0]));
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => {
    e.preventDefault(); drop.classList.remove('over');
    take(e.dataTransfer.files[0]);
  });
}

/* ── square crop for PFP ────────────────────────────────────────────── */
function cropSquare(img, scale, ox, oy) {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, S, S);
  const base = Math.max(S / img.width, S / img.height) * scale;
  const w = img.width * base, h = img.height * base;
  ctx.drawImage(img, S / 2 - w / 2 + ox * S, S / 2 - h / 2 + oy * S, w, h);
  return c;
}

/* drag to re-center the PFP crop */
function bindPfpDrag() {
  const box = $('#stage-box');
  if (!box) return;
  let dragging = false, lx = 0, ly = 0;
  box.addEventListener('pointerdown', e => {
    if (!state.img) return;
    dragging = true; lx = e.clientX; ly = e.clientY;
    box.setPointerCapture(e.pointerId);
  });
  box.addEventListener('pointermove', e => {
    if (!dragging) return;
    state.ox += (e.clientX - lx) / 400;
    state.oy += (e.clientY - ly) / 400;
    state.ox = clamp(state.ox, -1, 1);
    state.oy = clamp(state.oy, -1, 1);
    lx = e.clientX; ly = e.clientY;
    render();
  });
  box.addEventListener('pointerup', () => { dragging = false; });
}

/* ── render pipeline ────────────────────────────────────────────────── */
function buildGrid() {
  const theme = THEMES[state.theme];
  const charset = CHARSETS[state.charset];

  if (tool === 'banner') {
    const src = textToSource(state.text || 'REIGN', 960, 420);
    const rows = Math.max(8, Math.round(state.cols * (420 / 960) * 0.5));
    return { grid: imageToGrid(src, state.cols, rows, {
      dither: state.dither, invert: state.invert,
    }), charset, theme };
  }

  if (tool === 'pfp') {
    if (!state.img) return null;
    const src = state.img ? cropSquare(state.img, state.scale, state.ox, state.oy) : null;
    return { grid: imageToGrid(src, state.pfpGrid, state.pfpGrid, {
      dither: state.dither, invert: state.invert,
    }), charset, theme, pfp: true };
  }

  if (!state.img) return null;
  const cols = state.cols;
  const ratio = state.img.height / state.img.width;
  const rows = clamp(Math.round(cols * ratio * 0.5), 8, 400); // mono cell≈2:1
  return { grid: imageToGrid(state.img, cols, rows, {
    dither: state.dither, invert: state.invert,
  }), charset, theme };
}

function currentText() {
  const b = buildGrid();
  if (!b) return '';
  return gridToText(b.grid.lum, b.grid.cols, b.grid.rows, b.charset, { invert: false });
}
function currentAnsi() {
  const b = buildGrid();
  if (!b) return '';
  return gridToAnsi(b.grid.lum, b.grid.rgb, b.grid.cols, b.grid.rows, b.charset, b.theme, { invert: false });
}
function currentCanvas() {
  const b = buildGrid();
  if (!b) return document.createElement('canvas');
  return gridToPng(b.grid, b.charset, b.theme, {
    cell: tool === 'pfp' ? Math.max(6, Math.round(512 / b.grid.cols)) : state.cell,
    circle: b.pfp, ring: b.pfp ? state.ring : 0,
    sourceColor: state.sourceColor && tool !== 'banner',
    aspect: b.pfp ? 1 : 2,
  });
}

function render() {
  const box = $('#preview');
  if (!box) return;
  const b = buildGrid();
  if (!b) {
    box.innerHTML = `<p class="hint" style="padding:40px">drop an image to begin</p>`;
    return;
  }
  const meta = $('#meta');
  if (meta) {
    meta.textContent = `${b.grid.cols}×${b.grid.rows} · ${state.charset} · ${THEMES[state.theme].label}` +
      (state.dither !== 'none' ? ` · ${state.dither}` : '');
  }
  if (view === 'text') {
    const text = gridToText(b.grid.lum, b.grid.cols, b.grid.rows, b.charset);
    const esc = text.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    box.innerHTML = `<pre class="preview-text">${esc}</pre>`;
  } else {
    const c = currentCanvas();
    box.innerHTML = '';
    box.appendChild(c);
  }
}

/* demo sample so the page never opens empty */
async function loadSample() {
  if (tool === 'banner') return;
  try {
    const src = tool === 'pfp' ? '../assets/ref-whale-poster.png' : '../assets/ref-clouds.png';
    const img = new Image();
    img.src = src;
    await img.decode();
    state.img = img;
    state.fileName = tool === 'pfp' ? 'sample-whale' : 'sample-clouds';
  } catch { /* keep empty state */ }
}

async function init() {
  fillSelects();
  // sensible defaults per tool
  const cs = $('#charset');
  const di = $('#dither');
  if (tool === 'pfp' && cs) { cs.value = 'whaleCode'; state.charset = 'whaleCode'; }
  if (tool === 'banner' && cs) { cs.value = 'blocks'; state.charset = 'blocks'; }
  if (tool === 'banner' && di) { di.value = 'bayer'; state.dither = 'bayer'; }
  if (tool === 'generator' && cs) { cs.value = 'rampFine'; state.charset = 'rampFine'; }
  bindInputs();
  bindDrop();
  bindPfpDrag();
  // paint initial value badges (kept empty in HTML so copy-lint stays quiet)
  const sv = $('#scale-val'); if (sv) sv.textContent = state.scale.toFixed(2) + '\u00d7';
  const rv = $('#ring-val'); if (rv) rv.textContent = String(state.ring);
  const pv = $('#pfp-grid-val'); if (pv) pv.textContent = String(state.pfpGrid);
  const cv = $('#cols-val'); if (cv) cv.textContent = String(state.cols);
  const cl = $('#cell-val'); if (cl) cl.textContent = String(state.cell);
  await loadSample();
  render();
}

init();
