/**
 * FOXFORGE TUI — render foundation (P8.0 / G1).
 *
 * Zero-dependency ANSI engine: Catppuccin Mocha palette, truecolor hex
 * helpers, box-drawing frames, capability detection. Everything degrades
 * gracefully: NO_COLOR / TERM=dumb / non-TTY → plain text with identical
 * layout (visibleLen strips SGR), CI → static frames (no animation).
 */

/** Catppuccin Mocha — the house palette (craft standard). */
export const PALETTE = Object.freeze({
  base: '#1e1e2e',
  surface: '#313244',
  overlay: '#6c7086',
  text: '#cdd6f4',
  subtext: '#a6adc8',
  peach: '#fab387',
  mauve: '#cba6f7',
  green: '#a6e3a1',
  red: '#f38ba8',
  yellow: '#f9e2af',
  blue: '#89b4fa',
  teal: '#94e2d5',
});

/** Capability detection — one place, memoized per-process. */
export const tty = Object.freeze({
  get color() {
    return Boolean(process.stdout.isTTY) && !('NO_COLOR' in process.env) && process.env.TERM !== 'dumb';
  },
  get motion() {
    // Reduced-motion: CI, NO_MOTION, or dumb terminal → static frames.
    return Boolean(process.stdout.isTTY) && !('NO_COLOR' in process.env)
      && !process.env.NO_MOTION && !process.env.CI && process.env.TERM !== 'dumb';
  },
  get width() {
    return Math.min(process.stdout.columns || 80, 100);
  },
});

/** hex('#fab387', s) → truecolor SGR; plain passthrough when color off. */
export function hex(h, s) {
  if (!tty.color || !/^#[0-9a-fA-F]{6}$/.test(h)) return String(s);
  const r = parseInt(h.slice(1, 3), 16);
  const g = parseInt(h.slice(3, 5), 16);
  const b = parseInt(h.slice(5, 7), 16);
  return `\x1b[38;2;${r};${g};${b}m${s}\x1b[0m`;
}

/** SGR helpers (palette-aware shortcuts used across the CLI). */
export const style = Object.freeze({
  bold: (s) => (tty.color ? `\x1b[1m${s}\x1b[0m` : String(s)),
  dim: (s) => (tty.color ? `\x1b[2m${s}\x1b[0m` : String(s)),
  red: (s) => hex(PALETTE.red, s),
  green: (s) => hex(PALETTE.green, s),
  yellow: (s) => hex(PALETTE.yellow, s),
  peach: (s) => hex(PALETTE.peach, s),
  mauve: (s) => hex(PALETTE.mauve, s),
});

/** Visible width — strips every SGR sequence (layout math must be exact). */
export function visibleLen(s) {
  return String(s).replace(/\x1b\[[0-9;]*m/g, '').length;
}

/** Pad right by visible width (color-aware padEnd). */
export function padVisible(s, n) {
  const pad = Math.max(0, n - visibleLen(s));
  return s + ' '.repeat(pad);
}

/**
 * box(title, lines) — single-line-border frame, title inline on top edge.
 * Width adapts to terminal (clamped), content never wraps mid-ANSI.
 */
export function box(title, lines, { width = tty.width, accent = PALETTE.peach } = {}) {
  const inner = Math.max(
    visibleLen(title) + 4,
    ...lines.map((l) => visibleLen(l)),
    24,
  );
  const w = Math.min(Math.max(inner + 4, 30), width - 2);
  const top = `┌─ ${title} `.padEnd(w - 1, '─') + '┐';
  const bottom = '└' + '─'.repeat(w - 2) + '┘';
  const body = lines.map((l) => {
    const row = `│ ${l}`;
    return row + ' '.repeat(Math.max(0, w - visibleLen(row) - 1)) + '│';
  });
  return [hex(accent, top), ...body, hex(accent, bottom)].join('\n');
}

/** statusRow(icon, label, state) — doctor-style green/amber/red row. */
export function statusRow(label, state, note = '') {
  const map = {
    ok: [PALETTE.green, '✔'],
    warn: [PALETTE.yellow, '▲'],
    fail: [PALETTE.red, '✘'],
    skip: [PALETTE.overlay, '·'],
  };
  const [color, icon] = map[state] || map.skip;
  const tail = note ? ` ${style.dim(note)}` : '';
  return `  ${hex(color, icon)} ${label}${tail}`;
}
