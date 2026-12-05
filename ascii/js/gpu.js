/* gpu.js — REIGN WebGPU ASCII renderer.
 *
 * One render pass, analytic bloom (neighborhood luminance halo), film grain,
 * CRT scanlines, Bayer-dithered halftone mode, mouse falloff, domain-warp.
 * Falls back to Canvas2D when WebGPU is unavailable or the device is lost.
 *
 * Pipeline: fullscreen triangle → fragment shader
 *   source (image | procedural plasma | procedural rain | text canvas)
 *   → BT.709 luminance → charset index → glyph atlas lookup → theme color
 *   → ambient glow (5×5 cell kernel) → grain / scanlines / vignette.
 */

import { buildAtlas, hexToRgba01, prefersReducedMotion } from './core.js';

const WGSL = /* wgsl */ `
struct U {
  res: vec2f,        // canvas px
  grid: vec2f,       // cell columns, rows
  atlasDims: vec2f,  // atlas cols, rows
  mouse: vec2f,      // cell coords
  time: f32,
  charsetLen: f32,
  mode: f32,         //0 glyph ·1 halftone
  invert: f32,
  grain: f32,
  warp: f32,
  glowAmt: f32,
  scanlines: f32,
  mouseAmt: f32,
  seed: f32,
  procedural: f32,   //0 image ·1 plasma ·2 rain
  flags: f32,
  bg: vec4f,
  fg: vec4f,
  glow: vec4f,
};

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;
@group(0) @binding(3) var atlas: texture_2d<f32>;

var<private> BAYER: array<f32, 64> = array<f32, 64>(
   0.0,32.0, 8.0,40.0, 2.0,34.0,10.0,42.0,
  48.0,16.0,56.0,24.0,50.0,18.0,58.0,26.0,
  12.0,44.0, 4.0,36.0,14.0,46.0, 6.0,38.0,
  60.0,28.0,52.0,20.0,62.0,30.0,54.0,22.0,
   3.0,35.0,11.0,43.0, 1.0,33.0, 9.0,41.0,
  51.0,19.0,59.0,27.0, 49.0,17.0,57.0,25.0,
  15.0,47.0, 7.0,39.0, 13.0,45.0, 5.0,37.0,
  63.0,31.0,55.0,23.0, 61.0,29.0,53.0,21.0,
);

fn hash21(p: vec2f) -> f32 {
  var q = fract(p * vec2f(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn srgbToLin(c: f32) -> f32 {
  return select(pow((c + 0.055) / 1.055, 2.4), c / 12.92, c <= 0.04045);
}
fn linToSrgb(c: f32) -> f32 {
  return select(1.055 * pow(c, 1.0 / 2.4) - 0.055, c * 12.92, c <= 0.0031308);
}
fn bt709(rgb: vec3f) -> f32 {
  let lin = vec3f(srgbToLin(rgb.r), srgbToLin(rgb.g), srgbToLin(rgb.b));
  let l = 0.2126 * lin.r + 0.7152 * lin.g + 0.0722 * lin.b;
  return clamp(linToSrgb(clamp(l, 0.0, 1.0)), 0.0, 1.0);
}

fn proceduralLum(uv: vec2f) -> f32 {
  if (u.procedural > 1.5) {
    // matrix rain — per-column falling trail
    let col = floor(uv.x * u.grid.x);
    let speed = 0.35 + hash21(vec2f(col, u.seed)) * 1.1;
    let head = fract(hash21(vec2f(col, u.seed + 7.0)) + u.time * 0.11 * speed);
    let d = uv.y - head;
    var v = 0.0;
    if (d >= 0.0 && d < 0.4) { v = exp(-d * 9.0); }
    v += exp(-abs(d) * 70.0) * 0.9;
    v *= 0.55 + 0.45 * hash21(vec2f(col, floor(uv.y * u.grid.y)));
    return clamp(v, 0.0, 1.0);
  }
  // plasma — layered sines + slow domain drift
  let t = u.time * 0.4;
  var v = sin(uv.x * 6.0 + t) + sin(uv.y * 5.0 - t * 0.8)
        + sin((uv.x + uv.y) * 4.0 + t * 0.6)
        + sin(length(uv - vec2f(0.5, 0.45)) * 11.0 - t * 1.2);
  return clamp(0.5 + v * 0.16, 0.0, 1.0);
}

fn srcLum(uv: vec2f) -> f32 {
  if (u.procedural > 0.5) { return proceduralLum(uv); }
  return bt709(textureSample(src, smp, uv).rgb);
}

struct VSOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VSOut {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var out: VSOut;
  let xy = p[vi];
  out.pos = vec4f(xy, 0.0, 1.0);
  out.uv = vec2f((xy.x + 1.0) * 0.5, 1.0 - (xy.y + 1.0) * 0.5); // y-down uv
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  let frag = in.pos.xy;
  let cellPx = u.res / u.grid;
  let cell = floor(frag / cellPx);
  let local = fract(frag / cellPx);

  // source uv with gentle domain warp (frozen when time is frozen)
  var uv = (cell + vec2f(0.5, 0.5)) / u.grid;
  uv += u.warp * vec2f(
    sin(uv.y * 6.2831 + u.time * 0.6),
    cos(uv.x * 5.0 - u.time * 0.45),
  ) / u.grid;
  uv = clamp(uv, vec2f(0.001), vec2f(0.999));

  var lum = srcLum(uv);
  if (u.invert > 0.5) { lum = 1.0 - lum; }

  // mouse falloff — brighten cells near cursor
  if (u.mouseAmt > 0.0) {
    let d = distance(cell, u.mouse);
    lum = clamp(lum + u.mouseAmt * exp(-d * d * 0.012), 0.0, 1.0);
  }

  // ambient glow:5×5 cell neighborhood of source luminance
  var gsum = 0.0;
  let invGrid = 1.0 / u.grid;
  for (var dy = -2; dy <= 2; dy = dy + 1) {
    for (var dx = -2; dx <= 2; dx = dx + 1) {
      let w = exp(-f32(dx * dx + dy * dy) * 0.35);
      let nuv = clamp(uv + vec2f(f32(dx), f32(dy)) * invGrid, vec2f(0.001), vec2f(0.999));
      var nl = srcLum(nuv);
      if (u.invert > 0.5) { nl = 1.0 - nl; }
      gsum += nl * w;
    }
  }
  let glowL = gsum / 11.5; // weight sum ≈11.5

  var col = u.bg.rgb;
  var a = 0.0;

  if (u.mode > 0.5) {
    // halftone — dot coverage grows with luminance, Bayer-dithered edge
    // (ref: coarse dithered photos)
    let thr = BAYER[(u32(cell.y) % 8u) * 8u + (u32(cell.x) % 8u)] / 64.0;
    let dist = length(local - vec2f(0.5)) * 1.4142;
    let radius = sqrt(lum) * 0.72 + (thr - 0.5) * 0.22;
    a = step(dist, radius);
    col = mix(u.bg.rgb, u.fg.rgb, a);
  } else {
    // glyph mode — atlas lookup with per-cell inset + shimmer
    let n = max(u.charsetLen, 1.0);
    let idx = clamp(floor(lum * (n - 0.5)), 0.0, n - 1.0);
    let gx = idx % u.atlasDims.x;
    let gy = floor(idx / u.atlasDims.x);
    let g = (local - vec2f(0.5)) * 0.92 + vec2f(0.5);
    let auv = vec2f((gx + g.x) / u.atlasDims.x, (gy + g.y) / u.atlasDims.y);
    let glyph = textureSample(atlas, smp, auv).r;
    let shimmer = 0.92 + 0.08 * hash21(cell + floor(u.time * 2.0));
    a = smoothstep(0.18, 0.62, glyph) * shimmer;
    col = mix(u.bg.rgb, u.fg.rgb, a);
  }

  // ambient bloom — halo of the glow color around dense areas
  col += u.glow.rgb * u.glowAmt * glowL * (0.22 + 0.78 * a) * (0.35 + 0.65 * lum);

  // vignette
  let vd = length(in.uv - vec2f(0.5));
  col *= 1.0 - 0.32 * pow(clamp(vd * 1.45, 0.0, 1.0), 2.2);

  // CRT scanlines (per cell row)
  if (u.scanlines > 0.0) {
    let sl = step(0.5, fract(frag.y / cellPx.y * 0.5));
    col *= 1.0 - u.scanlines * 0.30 * sl;
  }

  // film grain
  if (u.grain > 0.0) {
    let gnoise = hash21(frag + vec2f(u.seed, u.time * 61.7));
    col += (gnoise - 0.5) * u.grain;
  }

  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

export class AsciiGPU {
  static async supported() {
    return typeof navigator !== 'undefined' && !!navigator.gpu;
  }

  constructor(canvas) {
    this.canvas = canvas;
    this.raf = 0;
    this.running = false;
    this.destroyed = false;
    this.reduced = prefersReducedMotion();
    this.time0 = performance.now();
    this.state = {
      theme: null, charset: 'ramp', mode: 'glyph',
      procedural: 0, invert: 0, warp: 0.35,
      mouse: [-999, -999], mouseAmt: 0,
      cellPx: 12, seed: Math.random() * 1000,
    };
    this.onFallback = null;
    this.onReady = null;
  }

  async init() {
    if (!navigator.gpu) throw new Error('no-webgpu');
    this.adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!this.adapter) throw new Error('no-adapter');
    this.device = await this.adapter.requestDevice();
    this.device.lost.then(info => {
      if (!this.destroyed && info.reason !== 'destroyed') this._fallback('device-lost');
    });
    this.ctx = this.canvas.getContext('webgpu');
    if (!this.ctx) throw new Error('no-context');
    this.format = navigator.gpu.getPreferredCanvasFormat
      ? navigator.gpu.getPreferredCanvasFormat()
      : (this.ctx.getPreferredFormat ? this.ctx.getPreferredFormat(this.adapter) : 'bgra8unorm');
    this.ctx.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });

    this.sampler = this.device.createSampler({
      magFilter: 'linear', minFilter: 'linear',
      addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
    });
    this.uniformBuf = this.device.createBuffer({
      size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.ubo = new Float32Array(32);
    this.pipeline = this.device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: this._shader(), entryPoint: 'vs' },
      fragment: {
        module: this._shaderModule || this._shader(),
        entryPoint: 'fs',
        targets: [{ format: this.format }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this._bindGroup = null;
    this._atlasKey = null;
    this.setCharset(this.state.charset);
    return this;
  }

  _shader() {
    if (!this._shaderModule) {
      this._shaderModule = this.device.createShaderModule({ code: WGSL });
    }
    return this._shaderModule;
  }

  /* ── state setters ─────────────────────────────────────────────────── */
  setTheme(theme) { this.state.theme = theme; this.state.mode = theme.mode; }
  setCharset(name, chars) {
    this.state.charset = name;
    this._chars = chars;
    this._rebuildAtlas();
  }
  setInvert(v) { this.state.invert = v ? 1 : 0; }
  setWarp(v) { this.state.warp = v; }
  setMouse(cell, amt) {
    this.state.mouse = cell;
    this.state.mouseAmt = amt;
  }

  async setSource(source) {
    // source: {kind:'image'|'canvas'|'none', el, procedural:0|1|2}
    if (source.procedural !== undefined) {
      this.state.procedural = source.procedural;
      if (!this._dummy) await this._makeDummy();
      this._rebuildBind();
      return;
    }
    const el = source.el;
    const bmp = el instanceof ImageBitmap ? el : await createImageBitmap(el);
    this._srcBitmap?.close?.();
    this._srcBitmap = bmp;
    const old = this._srcTex;
    this._srcTex = this.device.createTexture({
      size: [bmp.width, bmp.height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.copyExternalImageToTexture(
      { source: bmp, flipY: false },
      { texture: this._srcTex },
      [bmp.width, bmp.height],
    );
    old?.destroy();
    this.state.procedural = 0;
    this._rebuildBind();
  }

  async _makeDummy() {
    const c = new OffscreenCanvas(1, 1);
    const cx = c.getContext('2d');
    cx.fillStyle = '#000'; cx.fillRect(0, 0, 1, 1);
    this._dummy = this.device.createTexture({
      size: [1, 1], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.copyExternalImageToTexture({ source: c }, { texture: this._dummy }, [1, 1]);
  }

  _rebuildAtlas() {
    if (!this.device) return;
    const chars = this._chars || ' .:-=+*#%@';
    const atlas = buildAtlas(chars, 64);
    this._atlasInfo = atlas;
    const old = this._atlasTex;
    this._atlasTex = this.device.createTexture({
      size: [atlas.canvas.width, atlas.canvas.height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.copyExternalImageToTexture(
      { source: atlas.canvas },
      { texture: this._atlasTex },
      [atlas.canvas.width, atlas.canvas.height],
    );
    old?.destroy();
    this._atlasKey = this.state.charset;
    this._rebuildBind();
  }

  _rebuildBind() {
    if (!this.device || !this._atlasTex) return;
    const src = this._srcTex || this._dummy;
    if (!src) return;
    this._bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: src.createView() },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: this._atlasTex.createView() },
      ],
    });
  }

  /* ── loop ──────────────────────────────────────────────────────────── */
  start() {
    if (this.running) return;
    this.running = true;
    const tick = () => {
      if (!this.running || this.destroyed) return;
      this._frame();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  stop() { this.running = false; cancelAnimationFrame(this.raf); }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w; this.canvas.height = h;
    }
  }

  _frame() {
    if (!this._bindGroup) return;
    this.resize();
    const s = this.state;
    const t = this.reduced ? 0 : (performance.now() - this.time0) / 1000;
    const W = this.canvas.width, H = this.canvas.height;
    const cell = Math.max(6, Math.round(s.cellPx * Math.min(window.devicePixelRatio || 1, 2)));
    const cols = Math.max(8, Math.floor(W / cell));
    const rows = Math.max(6, Math.floor(H / cell));
    const th = s.theme || { bg: '#000', fg: '#fff', glow: '#fff', grain: 0.1, scanlines: 0, glowAmt: 0.5, invert: 0 };
    const u = this.ubo;
    u.fill(0);
    u[0] = W; u[1] = H;
    u[2] = cols; u[3] = rows;
    u[4] = this._atlasInfo?.cols || 1; u[5] = this._atlasInfo?.rows || 1;
    u[6] = s.mouse[0]; u[7] = s.mouse[1];
    u[8] = t;
    u[9] = this._atlasInfo?.len || 1;
    u[10] = s.mode === 'halftone' ? 1 : 0;
    u[11] = s.invert;
    u[12] = th.grain ?? 0.1;
    u[13] = s.warp;
    u[14] = th.glowAmt ?? 0.5;
    u[15] = th.scanlines ?? 0;
    u[16] = s.mouseAmt;
    u[17] = s.seed;
    u[18] = s.procedural;
    u[19] = 0;
    u.set(hexToRgba01(th.bg), 20);
    u.set(hexToRgba01(th.fg), 24);
    u.set(hexToRgba01(th.glow), 28);
    this.device.queue.writeBuffer(this.uniformBuf, 0, u);

    const enc = this.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: this.ctx.getCurrentTexture().createView(),
        loadOp: 'clear', storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
      }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this._bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  _fallback(reason) {
    this.stop();
    this.onFallback?.(reason);
  }

  destroy() {
    this.destroyed = true;
    this.stop();
    try { this.ctx?.unconfigure(); } catch { /* noop */ }
    this._srcTex?.destroy?.();
    this._atlasTex?.destroy?.();
    this._dummy?.destroy?.();
    this._srcBitmap?.close?.();
  }
}
