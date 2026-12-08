/**
 * FOXFORGE TUI — animation engine (P8.0 / G3).
 *
 * Frame clock (30fps budget) + easing + spinner/progress generators.
 * Contract: every animation must stop instantly when `tty.motion` is false
 * (CI / NO_COLOR / NO_MOTION) — callers render the FINAL/static frame instead.
 * The cursor is always restored on exit (see withCursor).
 */

import { tty } from './render.js';

export const FPS = 30;
export const FRAME_MS = Math.round(1000 / FPS);

/** Easing — easeOutCubic feels snappy for UI micro-motion. */
export const ease = Object.freeze({
  linear: (t) => t,
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
});

/**
 * Anim — finite/looping frame sequence over wall-clock time.
 * `frames` may be static strings or `(p) => string` painters (progress).
 */
export class Anim {
  constructor(frames, { loop = false, dur = 800, paint = null } = {}) {
    if ((!Array.isArray(frames) || frames.length === 0) && !paint) {
      throw new Error('Anim: frames required (or paint)');
    }
    this.frames = Array.isArray(frames) ? frames : [];
    this.loop = loop;
    this.dur = dur;
    this.paint = paint; // optional (p) => frame — overrides frames
    this.t0 = null;
    this.done = false;
  }

  /** frameAt(nowMs) → current frame string; marks done when finished. */
  frameAt(nowMs) {
    if (this.t0 === null) this.t0 = nowMs;
    let p = (nowMs - this.t0) / this.dur;
    if (p >= 1) {
      if (this.loop) {
        this.t0 = nowMs;
        p = 0;
      } else {
        this.done = true;
        p = 1;
      }
    }
    const e = ease.outCubic(Math.min(1, Math.max(0, p)));
    if (this.paint) return this.paint(e);
    const idx = Math.min(this.frames.length - 1, Math.floor(e * this.frames.length));
    return this.frames[idx];
  }

  /** Static frame for reduced-motion contexts (final state, no clock). */
  staticFrame() {
    if (this.paint) return this.paint(1);
    return this.frames[this.frames.length - 1];
  }
}

/** Spinner sets — braille dots (default) + forge block (brand). */
export const spinners = Object.freeze({
  dots: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
  forge: ['▖', '▘', '▝', '▗'],
  line: ['─', '╲', '│', '╱'],
});

/** spinnerFrame(set, tick) — pure function → easy to unit-test. */
export function spinnerFrame(set, tick) {
  const frames = spinners[set] || spinners.dots;
  return frames[Math.abs(tick) % frames.length];
}

/** progressFrame(p, width) — block bar, clamped 0..1. */
export function progressFrame(p, width = 24) {
  const n = Math.max(0, Math.min(width, Math.round(p * width)));
  return '█'.repeat(n) + '░'.repeat(width - n);
}

/**
 * runFrameLoop(onFrame, { fps }) — drives onFrame(now) until onFrame
 * returns false or stop() is called. Honors tty.motion: when motion is
 * off, onFrame is called EXACTLY ONCE with {motion:false} (caller renders
 * the static frame) and returns a no-op handle. Always clearable — no
 * leaked timers in tests or CI.
 */
export function runFrameLoop(onFrame, { fps = FPS } = {}) {
  if (!tty.motion) {
    onFrame(Date.now(), { motion: false });
    return { stop() {} };
  }
  const iv = setInterval(() => {
    const r = onFrame(Date.now(), { motion: true });
    if (r === false) clearInterval(iv);
  }, Math.round(1000 / fps));
  return {
    stop() {
      clearInterval(iv);
    },
  };
}

/**
 * withCursor(fn) — hides cursor for the duration of fn, restores on ANY exit
 * (normal, throw, SIGINT). Alt-screen optional for full-screen TUIs.
 */
export async function withCursor(fn, { altScreen = false } = {}) {
  const out = process.stdout;
  if (!out.isTTY) return fn();
  out.write(altScreen ? '\x1b[?1049h\x1b[?25l' : '\x1b[?25l');
  const restore = () => {
    out.write(altScreen ? '\x1b[?25h\x1b[?1049l' : '\x1b[?25h');
  };
  const onSig = () => {
    restore();
    process.exit(130);
  };
  process.once('SIGINT', onSig);
  try {
    return await fn();
  } finally {
    process.removeListener('SIGINT', onSig);
    restore();
  }
}

/** delay(ms) — sleep helper for pacing animations (skipped when no motion). */
export function delay(ms) {
  if (!tty.motion) return Promise.resolve();
  return new Promise((r) => setTimeout(r, ms));
}
