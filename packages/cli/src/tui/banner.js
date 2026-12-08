/**
 * FOXFORGE TUI — brand banner + key-request visuals (P8.0 / G2, G4).
 *
 * Full-color ASCII logo (Catppuccin Mocha), shimmer pass for animated
 * contexts, and the ACTIVATE panel frame. All functions return strings —
 * snapshot-testable without a TTY.
 */

import { PALETTE, hex, style, tty, box, visibleLen } from './render.js';
import { Anim } from './anim.js';

/** FOXFORGE wordmark — block glyphs, per-column coloring, stable width. */
const LOGO_LINES = [
  ' ███████╗ ██████╗ ███████╗ ██████╗██╗  ██╗',
  ' ██╔════╝██╔═══██╗██╔════╝██╔════╝╚██╗██╔╝',
  ' █████╗  ██║   ██║█████╗  ██║      ╚███╝  ',
  ' ██╔══╝  ██║   ██║██╔══╝  ██║      ██╔██╗ ',
  ' ██║     ╚██████╔╝██║     ╚██████╗██╔╝ ██╗',
  ' ╚═╝      ╚═════╝ ╚═╝      ╚═════╝╚═╝  ╚═╝',
];
const LOGO_WIDTH = Math.max(...LOGO_LINES.map((l) => l.length));

/**
 * banner({ version, shimmer }) — colored wordmark + tagline.
 * Each line carries ONE color wrap (runs stay intact for plain-text
 * consumers/tests); shimmer=true returns an Anim over hue-rotated frames.
 */
export function banner({ version = '', shimmer = false } = {}) {
  const stops = [PALETTE.peach, PALETTE.mauve, PALETTE.blue];
  const paint = (shift) =>
    LOGO_LINES.map((line, li) => {
      const padded = line.padEnd(LOGO_WIDTH, ' ');
      return hex(stops[(li + shift) % stops.length], padded);
    }).join('\n');

  const head = paint(0);
  const tail = [
    '',
    `  ${hex(PALETTE.peach, 'FORGE')} ${style.dim('·')} ${style.dim('secure by default')}` +
      (version ? ` ${style.dim('·')} ${hex(PALETTE.mauve, version)}` : ''),
  ].join('\n');

  if (!shimmer || !tty.motion) return head + tail;

  // Shimmer = rotate gradient across 6 frames (~0.6s loop).
  const frames = Array.from({ length: 6 }, (_, s) => paint(s) + tail);
  return new Anim(frames, { loop: true, dur: 600 });
}

/**
 * activatePanel(state) — the key-request screen (G4 state machine frame).
 * state: { phase, key, message, result }
 *   phase: idle | typing | validating | bound | error | keyless
 */
export function activatePanel(state = {}) {
  const {
    phase = 'idle',
    key = '',
    message = '',
    result = null,
  } = state;

  const titleMap = {
    idle: 'ACTIVATE',
    typing: 'ACTIVATE',
    validating: 'ACTIVATE · verifying',
    bound: 'ACTIVATE · success',
    error: 'ACTIVATE · failed',
    keyless: 'KEYLESS MODE',
  };

  const masked = key.length > 12 ? `${key.slice(0, 8)}…${key.slice(-4)}` : key;
  const inputLine = ` ${hex(PALETTE.blue, '›')} ${masked || style.dim('FF2-… press Enter')}${phase === 'typing' ? hex(PALETTE.peach, ' ◄') : ''}`;

  const lines = [];
  if (phase === 'keyless') {
    lines.push(style.green('  keyless — local features unlocked (no account needed)'));
    lines.push(style.dim('   online features: foxforge login'));
  } else {
    lines.push(inputLine);
    lines.push('');
    if (phase === 'validating') lines.push(`  ⣾  ${style.dim(message || 'verifying signature…')}`);
    else if (phase === 'bound') {
      lines.push(`  ${style.green('✔')} ${message || 'device bound'}`);
      if (result?.expires) lines.push(`  ${style.dim(`expires ${result.expires}`)}`);
      if (result?.seats != null) lines.push(`  ${style.dim(`${result.seats} seat(s) left`)}`);
    } else if (phase === 'error') {
      lines.push(`  ${style.red('✘')} ${style.red(message || 'invalid key')}`);
      lines.push(style.dim('   check the key or try again'));
    } else {
      lines.push(style.dim('   paste key (L) · Enter to verify · K for keyless · Q quit'));
    }
  }

  return box(titleMap[phase] || 'ACTIVATE', lines, {
    accent: phase === 'error' ? PALETTE.red : phase === 'bound' ? PALETTE.green : PALETTE.mauve,
  });
}

/**
 * shakeFrames(text) — 3-frame horizontal shake for error feedback (G4).
 * Returns Anim (finite). Reduced-motion → callers use staticFrame().
 */
export function shakeFrames(text) {
  const offsets = [0, -2, 2, -1, 1, 0];
  const frames = offsets.map((o) => (o < 0 ? ' '.repeat(-o) + text : text.slice(Math.abs(o))));
  return new Anim(frames, { dur: 300 });
}

/** successBanner(lines) — celebration strip for bound keys (pure ASCII). */
export function successBanner(lines = []) {
  const star = '*·.··.·*';
  return [
    `   ${hex(PALETTE.green, star)} ${hex(PALETTE.peach, 'ACTIVATED')} ${hex(PALETTE.green, star)}`,
    ...lines.map((l) => `   ${l}`),
  ].join('\n');
}

export { visibleLen };
