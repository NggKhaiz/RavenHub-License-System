/* core.js — REIGN ASCII design core: charsets, themes, BT.709 luminance,
 * dithering (Bayer8 / Atkinson / Floyd–Steinberg), glyph atlas, image→grid
 * conversion, ANSI/PNG export. Shared by the studio site and the tools.
 *
 * Techniques adapted from:
 *   Codeptor/ascii-shader-tsx  — BT.709 luminance, sRGB LUT, dither set
 *   neethanwu/ascii-art        — styles/dithers/export surface
 *   full-stack-skills/ascii-skills — banner & image→ascii conventions
 */

/* ── Charsets ─────────────────────────────────────────────────────────── */
export const CHARSETS = {
  ramp:       ' .:-=+*#%@',
  rampFine:   ' .`^",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$',
  minimal:    ' .+x#',
  blocks:     ' ░▒▓█',
  blocksOnly: ' ▒▓█',
  hex:        '0123456789ABCDEF',
  digits:     '0123456789',
  binary:     '01',
  whale:      ' .·:oO08SX#@%&8',
  whaleCode:  '0aA8X#*9Sx',
  katakana:   'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ',
  matrix:     '01ﾊﾐﾋｰｳｼﾅﾓﾆｻﾜﾂｵﾘｱﾎﾃﾏｹﾒｴｶｷﾑﾕﾗｾﾈｽﾀﾇﾍ',
  braille:    '⠀⠁⠂⠃⠄⠅⠆⠇⠈⠉⠊⠋⠌⠍⠎⠏⠐⠑⠒⠓⠔⠕⠖⠗⠘⠙⠚⠛⠜⠝⠞⠟⠠⠡⠢⠣⠤⠥⠦⠧⠨⠩⠪⠫⠬⠭⠮⠯⠰⠱⠲⠳⠴⠵⠶⠷⠸⠹⠺⠻⠼⠽⠾⠿',
  runes:      'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚻᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ',
  blocksWide: ' ▁▂▃▄▅▆▇█',
};

export const CHARSET_KEYS = Object.keys(CHARSETS);

/* ── Themes ──────────────────────────────────────────────────────────────
 * mode: 'glyph' (atlas characters) | 'halftone' (dotted bitmap, ref img1/2)
 * scanlines: CRT strength · grain: film grain · glow: ambient bloom amount */
export const THEMES = {
  deepsea: {
    label: 'Deep Sea', mode: 'glyph',
    bg: '#04060c', fg: '#e6edf7', glow: '#5fb0ff', accent: '#9fd8ff',
    grain: 0.10, scanlines: 0, glowAmt: 0.55, invert: 0,
  },
  poster: {
    label: 'Poster', mode: 'glyph',
    bg: '#050a16', fg: '#ffffff', glow: '#7ec8ff', accent: '#cfe6ff',
    grain: 0.14, scanlines: 0, glowAmt: 0.75, invert: 0,
  },
  halftone: {
    label: 'Halftone', mode: 'halftone',
    bg: '#000000', fg: '#ffffff', glow: '#ffffff', accent: '#ffffff',
    grain: 0.05, scanlines: 0, glowAmt: 0.10, invert: 0,
  },
  terminal: {
    label: 'Terminal', mode: 'glyph',
    bg: '#06120a', fg: '#8dffa8', glow: '#2dff70', accent: '#2dff70',
    grain: 0.07, scanlines: 0.35, glowAmt: 0.40, invert: 0,
  },
  amber: {
    label: 'Amber CRT', mode: 'glyph',
    bg: '#150d02', fg: '#ffbd59', glow: '#ff9d00', accent: '#ff9d00',
    grain: 0.08, scanlines: 0.5, glowAmt: 0.45, invert: 0,
  },
  matrix: {
    label: 'Matrix', mode: 'glyph',
    bg: '#000000', fg: '#2bff5f', glow: '#00ff41', accent: '#00ff41',
    grain: 0.06, scanlines: 0.2, glowAmt: 0.5, invert: 0,
  },
  paper: {
    label: 'Paper', mode: 'glyph',
    bg: '#f2ede2', fg: '#17130e', glow: '#17130e', accent: '#8a7f6a',
    grain: 0.06, scanlines: 0, glowAmt: 0.0, invert: 0,
  },
  mono: {
    label: 'Mono', mode: 'glyph',
    bg: '#101014', fg: '#ececf2', glow: '#ffffff', accent: '#9a9ab0',
    grain: 0.08, scanlines: 0, glowAmt: 0.3, invert: 0,
  },
  negative: {
    label: 'Negative', mode: 'glyph',
    bg: '#ececf2', fg: '#101014', glow: '#101014', accent: '#55556a',
    grain: 0.05, scanlines: 0, glowAmt: 0.0, invert: 1,
  },
};

export const THEME_KEYS = Object.keys(THEMES);

/* ── Color ──────────────────────────────────────────────────────────── */
export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function hexToRgba01(hex, a = 1) {
  const [r, g, b] = hexToRgb(hex);
  return [r / 255, g / 255, b / 255, a];
}

/* sRGB → linear → BT.709 → back to sRGB (ascii-shader-tsx rendering.md) */
function srgbToLin(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
function linToSrgb(c) { return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; }

export function luminance(r, g, b) { // r,g,b in0..255 → perceptual0..1
  const R = srgbToLin(r / 255), G = srgbToLin(g / 255), B = srgbToLin(b / 255);
  return Math.min(1, Math.max(0, linToSrgb(0.2126 * R + 0.7152 * G + 0.0722 * B)));
}

/* ── Dithering (operates on a lum grid,0..1 → quantized) ─────────────── */
const BAYER8 = [
   0, 32,  8, 40,  2, 34, 10, 42,
  48, 16, 56, 24, 50, 18, 58, 26,
  12, 44,  4, 36, 14, 46,  6, 38,
  60, 28, 52, 20, 62, 30, 54, 22,
   3, 35, 11, 43,  1, 33,  9, 41,
  51, 19, 59, 27, 49, 17, 57, 25,
  15, 47,  7, 39, 13, 45,  5, 37,
  63, 31, 55, 23, 61, 29, 53, 21,
];
export function bayerThreshold(x, y) { return (BAYER8[(y & 7) * 8 + (x & 7)] + 0.5) / 64; }

export function ditherLum(grid, cols, rows, algo) {
  const out = Float32Array.from(grid);
  if (algo === 'bayer') {
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      out[i] = out[i] >= bayerThreshold(x, y) ? 1 : 0;
    }
  } else if (algo === 'atkinson') {
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      const old = out[i];
      const nv = old >= 0.5 ? 1 : 0;
      out[i] = nv;
      const e = (old - nv) / 8;
      if (x + 1 < cols) out[i + 1] += e;
      if (x + 2 < cols) out[i + 2] += e;
      if (y + 1 < rows) {
        if (x > 0) out[i + cols - 1] += e;
        out[i + cols] += e;
        if (x + 1 < cols) out[i + cols + 1] += e;
        if (y + 2 < rows) out[i + 2 * cols] += e;
      }
    }
  } else if (algo === 'floyd') {
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      const old = out[i];
      const nv = old >= 0.5 ? 1 : 0;
      out[i] = nv;
      const e = old - nv;
      if (x + 1 < cols) out[i + 1] += e * 7 / 16;
      if (y + 1 < rows) {
        if (x > 0) out[i + cols - 1] += e * 3 / 16;
        out[i + cols] += e * 5 / 16;
        if (x + 1 < cols) out[i + cols + 1] += e * 1 / 16;
      }
    }
  }
  return out;
}

/* ── Image → lum/color grid (CPU path: tools + fallback) ─────────────── */
export function imageToGrid(source, cols, rows, { dither = 'none', invert = false } = {}) {
  const c = document.createElement('canvas');
  c.width = cols; c.height = rows;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, cols, rows);
  const { data } = ctx.getImageData(0, 0, cols, rows);
  const lum = new Float32Array(cols * rows);
  const rgb = new Uint8Array(cols * rows * 3);
  for (let i = 0; i < cols * rows; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    let L = luminance(r, g, b);
    if (invert) L = 1 - L;
    lum[i] = L;
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
  }
  const q = dither === 'none' ? lum : ditherLum(lum, cols, rows, dither);
  return { lum: q, rgb, cols, rows };
}

/* lum grid → characters (bright → dense char) */
export function gridToText(lum, cols, rows, charset, { invert = false } = {}) {
  const n = charset.length;
  const lines = [];
  for (let y = 0; y < rows; y++) {
    let line = '';
    for (let x = 0; x < cols; x++) {
      let L = lum[y * cols + x];
      if (invert) L = 1 - L;
      const idx = Math.min(n - 1, Math.max(0, Math.round(L * (n - 1))));
      line += charset[idx];
    }
    lines.push(line);
  }
  return lines.join('\n');
}

/* grid → ANSI truecolor text (cell color = source avg, theme-aware) */
export function gridToAnsi(lum, rgb, cols, rows, charset, theme, { invert = false } = {}) {
  const n = charset.length;
  const [br, bgc, bb] = hexToRgb(theme.bg);
  const dark = (luminance(br, bgc, bb) < 0.35);
  const lines = [];
  for (let y = 0; y < rows; y++) {
    let line = '';
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      let L = lum[i];
      if (invert) L = 1 - L;
      const idx = Math.min(n - 1, Math.max(0, Math.round(L * (n - 1))));
      const ch = charset[idx];
      if (ch === ' ') { line += ' '; continue; }
      const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
      // theme-tinted: mix source color toward theme fg on dark themes
      const [fr, fg2, fb] = hexToRgb(theme.fg);
      const mix = dark ? 0.55 : 0.35;
      const R = Math.round(r * (1 - mix) + fr * mix);
      const G = Math.round(g * (1 - mix) + fg2 * mix);
      const B = Math.round(b * (1 - mix) + fb * mix);
      line += `\x1b[38;2;${R};${G};${B}m${ch}`;
    }
    lines.push(line + '\x1b[0m');
  }
  return lines.join('\n');
}

/* ── Grid → PNG (tools export) ───────────────────────────────────────── */
export function gridToPng({ lum, rgb, cols, rows }, charset, theme, {
  cell = 12, invert = false, circle = false, ring = 0, scale = 1, sourceColor = false,
  aspect = 2, // row height = cell*aspect (2 = terminal glyph proportions)
} = {}) {
  const cellW = cell * scale;
  const cellH = cell * scale * aspect;
  const W = Math.round(cols * cellW), H = Math.round(rows * cellH);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, W, H);
  if (circle) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, Math.min(W, H) / 2 - ring, 0, Math.PI * 2);
    ctx.clip();
  }
  const n = charset.length;
  const fontPx = Math.max(6, Math.floor(cellW * 1.05));
  ctx.font = `${fontPx}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const dark = luminance(...hexToRgb(theme.bg)) < 0.35;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      let L = lum[i];
      if (invert) L = 1 - L;
      const idx = Math.min(n - 1, Math.max(0, Math.round(L * (n - 1))));
      const ch = charset[idx];
      if (ch === ' ') continue;
      if (rgb && sourceColor) {
        ctx.fillStyle = `rgb(${rgb[i * 3]},${rgb[i * 3 + 1]},${rgb[i * 3 + 2]})`;
      } else if (rgb && dark) {
        const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
        const [fr, fg2, fb] = hexToRgb(theme.fg);
        const m = 0.5;
        ctx.fillStyle = `rgb(${Math.round(r * (1 - m) + fr * m)},${Math.round(g * (1 - m) + fg2 * m)},${Math.round(b * (1 - m) + fb * m)})`;
      } else {
        ctx.fillStyle = theme.fg;
      }
      ctx.fillText(ch, (x + 0.5) * cellW, (y + 0.5) * cellH + fontPx * 0.04);
    }
  }
  if (circle && ring > 0) {
    ctx.restore();
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, Math.min(W, H) / 2 - ring / 2, 0, Math.PI * 2);
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = ring;
    ctx.stroke();
  } else if (circle) ctx.restore();
  return c;
}

/* ── Glyph atlas (GPU + fallback share the layout) ───────────────────── */
export function buildAtlas(chars, cell = 64, font = '600 44px ui-monospace, Menlo, Consolas, monospace') {
  const len = chars.length;
  const cols = Math.ceil(Math.sqrt(len));
  const rows = Math.ceil(len / cols);
  const c = document.createElement('canvas');
  c.width = cols * cell; c.height = rows * cell;
  const ctx = c.getContext('2d', { willReadFrequently: false });
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#fff';
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < len; i++) {
    const gx = (i % cols) * cell, gy = Math.floor(i / cols) * cell;
    ctx.fillText(chars[i], gx + cell / 2, gy + cell / 2 + cell * 0.03);
  }
  return { canvas: c, cols, rows, len, cell };
}

/* ── Text source (for the "live text" mode) ──────────────────────────── */
export function textToSource(text, w = 640, h = 360) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lines = String(text || 'REIGN').split('\n').slice(0, 6);
  const fs = Math.min(h / (lines.length + 1), w / (Math.max(...lines.map(l => l.length), 1) * 0.62));
  ctx.font = `700 ${Math.max(18, fs)}px ui-monospace, Menlo, Consolas, monospace`;
  const lh = fs * 1.15;
  const y0 = h / 2 - ((lines.length - 1) * lh) / 2;
  lines.forEach((l, i) => ctx.fillText(l, w / 2, y0 + i * lh));
  return c;
}

/* ── Misc ────────────────────────────────────────────────────────────── */
export function download(name, data, mime = 'text/plain') {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

export const prefersReducedMotion = () =>
  matchMedia('(prefers-reduced-motion: reduce)').matches;
