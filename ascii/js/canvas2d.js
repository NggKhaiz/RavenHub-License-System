/* canvas2d.js — fallback renderer when WebGPU is unavailable.
 * Same cell math + glyph atlas; bloom = blurred fg-layer re-tinted to the
 * theme glow color and composited with 'lighter'. */

import { buildAtlas, hexToRgb, prefersReducedMotion } from './core.js';

const BAYER8 = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

export class AsciiCanvas2D {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.running = false;
    this.reduced = prefersReducedMotion();
    this.time0 = performance.now();
    this.raf = 0;
    this.state = {
      theme: null, mode: 'glyph', invert: 0, warp: 0.35,
      procedural: 0, mouse: [-999, -999], mouseAmt: 0, cellPx: 12,
    };
    this._src = null;
    this._lumCache = null;
    this.onFallback = null;
  }

  setTheme(t) { this.state.theme = t; this.state.mode = t.mode; }
  setCharset(name, chars) {
    this.state.charset = name;
    this._atlas = buildAtlas(chars, 48, '600 36px ui-monospace, Menlo, Consolas, monospace');
  }
  setInvert(v) { this.state.invert = v ? 1 : 0; }
  setWarp(v) { this.state.warp = v; }
  setMouse(cell, amt) { this.state.mouse = cell; this.state.mouseAmt = amt; }

  async setSource(source) {
    if (source.procedural !== undefined) {
      this.state.procedural = source.procedural;
      this._src = null;
      this._lumCache = null;
      return;
    }
    this._src = source.el;
    this._lumCache = null;
    this.state.procedural = 0;
  }

  start() {
    if (this.running) return;
    this.running = true;
    const tick = () => {
      if (!this.running) return;
      this._frame();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  stop() { this.running = false; cancelAnimationFrame(this.raf); }
  destroy() { this.stop(); }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w; this.canvas.height = h;
      this._lumCache = null;
    }
  }

  _sampleLum(cols, rows, t) {
    const key = `${cols}x${rows}`;
    if (this.state.procedural > 0) {
      const out = new Float32Array(cols * rows);
      const P = this.state.procedural;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const u = (x + 0.5) / cols, v = (y + 0.5) / rows;
          if (P === 2) {
            const h = Math.abs(Math.sin(x * 127.1 + 311.7) * 43758.5453) % 1;
            const speed = 0.35 + h * 1.1;
            const head = ((h * 7.3) + t * 0.11 * speed) % 1;
            const d = v - head;
            let val = d >= 0 && d < 0.4 ? Math.exp(-d * 9) : 0;
            val += Math.exp(-Math.abs(d) * 70) * 0.9;
            const cellH = Math.abs(Math.sin(x * 91.7 + y * 13.1) * 43758.5453) % 1;
            out[y * cols + x] = Math.min(1, val * (0.55 + 0.45 * cellH));
          } else {
            const tt = t * 0.4;
            const vsum = Math.sin(u * 6 + tt) + Math.sin(v * 5 - tt * 0.8)
              + Math.sin((u + v) * 4 + tt * 0.6)
              + Math.sin(Math.hypot(u - 0.5, v - 0.45) * 11 - tt * 1.2);
            out[y * cols + x] = Math.min(1, Math.max(0, 0.5 + vsum * 0.16));
          }
        }
      }
      return out;
    }
    if (!this._lumCache || this._lumCache.key !== key) {
      const c = document.createElement('canvas');
      c.width = cols; c.height = rows;
      const cx = c.getContext('2d', { willReadFrequently: true });
      cx.imageSmoothingEnabled = true;
      cx.drawImage(this._src, 0, 0, cols, rows);
      const { data } = cx.getImageData(0, 0, cols, rows);
      const out = new Float32Array(cols * rows);
      for (let i = 0; i < out.length; i++) {
        const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
        out[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; // fast path ok for fallback
      }
      this._lumCache = { key, out };
    }
    return this._lumCache.out;
  }

  _frame() {
    this.resize();
    const s = this.state;
    const th = s.theme;
    if (!th) return;
    const t = this.reduced ? 0 : (performance.now() - this.time0) / 1000;
    const W = this.canvas.width, H = this.canvas.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cell = Math.max(6, Math.round(s.cellPx * dpr));
    const cols = Math.max(8, Math.floor(W / cell));
    const rows = Math.max(6, Math.floor(H / cell));
    const lum = this._sampleLum(cols, rows, t);
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, W, H);

    const [gr, gg, gb] = hexToRgb(th.glow);
    const n = this._atlas ? this._atlas.len : 10;
    const acols = this._atlas ? this._atlas.cols : 4;
    const cellW = W / cols, cellH = H / rows;

    // layer1: white glyphs / dots
    const layer = document.createElement('canvas');
    layer.width = W; layer.height = H;
    const g = layer.getContext('2d');

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        let L = lum[y * cols + x];
        if (s.mouseAmt > 0) {
          const d = Math.hypot(x - s.mouse[0], y - s.mouse[1]);
          L = Math.min(1, L + s.mouseAmt * Math.exp(-d * d * 0.012));
        }
        if (s.invert) L = 1 - L;
        const px = x * cellW, py = y * cellH;

        if (s.mode === 'halftone') {
          const thr = (BAYER8[(y & 7) * 8 + (x & 7)] + 0.5) / 64;
          const rr = (Math.sqrt(L) * 0.72 + (thr - 0.5) * 0.22) * Math.min(cellW, cellH) * 0.72;
          if (rr > 0.5) {
            g.beginPath();
            g.arc(px + cellW / 2, py + cellH / 2, Math.min(rr, Math.min(cellW, cellH) * 0.62), 0, Math.PI * 2);
            g.fillStyle = '#fff';
            g.fill();
          }
          continue;
        }

        const idx = Math.min(n - 1, Math.max(0, Math.floor(L * (n - 0.5))));
        const gx = (idx % acols) * this._atlas.cell;
        const gy = Math.floor(idx / acols) * this._atlas.cell;
        const dw = cellW * 0.92, dh = cellH * 0.92;
        g.drawImage(
          this._atlas.canvas,
          gx, gy, this._atlas.cell, this._atlas.cell,
          px + (cellW - dw) / 2, py + (cellH - dh) / 2, dw, dh,
        );
      }
    }

    // tint white layer → theme fg
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = th.fg;
    g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'source-over';

    // bloom: blur a copy, tint to glow color, add
    if (th.glowAmt > 0.05) {
      const bloom = document.createElement('canvas');
      bloom.width = W; bloom.height = H;
      const b = bloom.getContext('2d');
      b.filter = `blur(${Math.max(4, Math.round(cell * 0.7))}px)`;
      b.drawImage(layer, 0, 0);
      b.filter = 'none';
      b.globalCompositeOperation = 'source-atop';
      b.fillStyle = th.glow;
      b.fillRect(0, 0, W, H);
      ctx.save();
      ctx.globalAlpha = Math.min(0.95, th.glowAmt * 0.85);
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(bloom, 0, 0);
      ctx.restore();
    }
    ctx.drawImage(layer, 0, 0);

    // CRT scanlines
    if (th.scanlines > 0) {
      ctx.save();
      ctx.globalAlpha = th.scanlines * 0.3;
      ctx.fillStyle = '#000';
      for (let y = 0; y < H; y += cellH * 2) ctx.fillRect(0, y, W, Math.max(1, cellH * 0.5));
      ctx.restore();
    }
    // film grain (cached noise pattern)
    if (th.grain > 0) {
      if (!this._noise) {
        const noise = document.createElement('canvas');
        noise.width = 96; noise.height = 96;
        const nctx = noise.getContext('2d');
        const img = nctx.createImageData(96, 96);
        for (let i = 0; i < img.data.length; i += 4) {
          const v = (Math.random() * 255) | 0;
          img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
          img.data[i + 3] = 255;
        }
        nctx.putImageData(img, 0, 0);
        this._noise = noise;
      }
      ctx.save();
      ctx.globalAlpha = th.grain * 0.4;
      ctx.globalCompositeOperation = 'overlay';
      ctx.fillStyle = ctx.createPattern(this._noise, 'repeat');
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
    // vignette
    const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.42, W / 2, H / 2, Math.max(W, H) * 0.72);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.34)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
  }
}
