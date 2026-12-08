/**
 * P8.0 — FOXFORGE TUI foundations: render · anim · banner.
 * Run: node --test test/unit/cli-tui.test.js
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { PALETTE, hex, style, visibleLen, padVisible, box, statusRow, tty } from '../../packages/cli/src/tui/render.js';
import { Anim, ease, spinners, spinnerFrame, progressFrame, runFrameLoop, delay } from '../../packages/cli/src/tui/anim.js';
import { banner, activatePanel, shakeFrames, successBanner } from '../../packages/cli/src/tui/banner.js';

/* Force color/motion ON regardless of test-runner TTY. */
const saved = {};
function forceTty({ color = true, motion = true } = {}) {
  saved.isTTY = process.stdout.isTTY;
  saved.cols = process.stdout.columns;
  saved.env = { ...process.env };
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
  delete process.env.NO_COLOR;
  delete process.env.NO_MOTION;
  delete process.env.CI;
  process.env.TERM = color || motion ? 'xterm-256color' : 'dumb';
  if (!color) process.env.NO_COLOR = '1';
  if (!motion) process.env.NO_MOTION = '1';
}
function restoreTty() {
  Object.defineProperty(process.stdout, 'isTTY', { value: saved.isTTY, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: saved.cols, configurable: true });
  for (const k of ['NO_COLOR', 'NO_MOTION', 'CI', 'TERM']) delete process.env[k];
  if (saved.env.TERM !== undefined) process.env.TERM = saved.env.TERM;
  if ('NO_COLOR' in saved.env) process.env.NO_COLOR = saved.env.NO_COLOR;
  if ('CI' in saved.env) process.env.CI = saved.env.CI;
}

describe('tui/render', () => {
  afterEach(restoreTty);

  test('hex() emits truecolor when color on, passthrough when off', () => {
    forceTty({ color: true });
    const s = hex(PALETTE.peach, 'X');
    assert.match(s, /\x1b\[38;2;250;179;135mX\x1b\[0m/);
    forceTty({ color: false });
    assert.equal(hex(PALETTE.peach, 'X'), 'X');
    assert.equal(hex('not-a-hex', 'X'), 'X'); // invalid never colors
  });

  test('visibleLen strips SGR — layout math stays exact', () => {
    forceTty({ color: true });
    const colored = hex(PALETTE.red, 'abc');
    assert.equal(visibleLen(colored), 3);
    assert.equal(visibleLen(style.bold('xy')), 2);
    assert.equal(visibleLen(padVisible(colored, 8)), 8);
    assert.equal(visibleLen(padVisible(colored, 3)), 3); // no over-pad
  });

  test('box() — every row has identical visible width; title inline', () => {
    forceTty({ color: true });
    const b = box('ACTIVATE', ['hello', hex(PALETTE.red, 'ERR longer line')]);
    const rows = b.split('\n');
    assert.ok(rows.length >= 3);
    const widths = new Set(rows.map(visibleLen));
    assert.equal(widths.size, 1, `ragged box: ${[...widths]}`);
    assert.match(rows[0], /ACTIVATE/);
    assert.match(rows.at(-1).replace(/\x1b\[[0-9;]*m/g, ''), /┘$/);
  });

  test('box() deterministic under NO_COLOR (plain layout)', () => {
    forceTty({ color: false });
    const b = box('T', ['x']);
    assert.ok(!b.includes('\x1b'));
    const widths = new Set(b.split('\n').map(visibleLen));
    assert.equal(widths.size, 1);
  });

  test('statusRow maps states to icons', () => {
    forceTty({ color: true });
    assert.match(statusRow('tls', 'ok'), /✔/);
    assert.match(statusRow('disk', 'warn'), /▲/);
    assert.match(statusRow('net', 'fail'), /✘/);
    assert.match(statusRow('skip', 'skip'), /·/);
  });

  test('palette frozen — brand colors cannot drift', () => {
    assert.ok(Object.isFrozen(PALETTE));
    assert.equal(PALETTE.peach, '#fab387');
    assert.equal(PALETTE.mauve, '#cba6f7');
    assert.equal(PALETTE.base, '#1e1e2e');
  });
});

describe('tui/anim', () => {
  afterEach(restoreTty);

  test('Anim finite progression: first → last, done flag', () => {
    const a = new Anim(['A', 'B', 'C'], { dur: 100 });
    assert.equal(a.frameAt(0), 'A');
    const mid = a.frameAt(60);
    assert.ok(['A', 'B', 'C'].includes(mid));
    assert.equal(a.frameAt(200), 'C');
    assert.equal(a.done, true);
    assert.equal(a.staticFrame(), 'C');
  });

  test('Anim loop never marks done, wraps frames', () => {
    const a = new Anim(['A', 'B'], { loop: true, dur: 50 });
    a.frameAt(0);
    a.frameAt(999);
    assert.equal(a.done, false);
    assert.ok(['A', 'B'].includes(a.frameAt(999)));
  });

  test('Anim paint mode drives progress bars', () => {
    const a = new Anim([], { dur: 100, paint: (p) => progressFrame(p, 10) });
    a.frameAt(0); // establishes t0
    const f = a.frameAt(100); // p=1 → full
    assert.equal(f, '█'.repeat(10));
    assert.equal(a.staticFrame(), '█'.repeat(10));
  });

  test('Anim rejects empty frames', () => {
    assert.throws(() => new Anim([]), /frames required/);
  });

  test('ease functions bounds', () => {
    for (const fn of Object.values(ease)) {
      assert.equal(fn(0), 0);
      assert.ok(Math.abs(fn(1) - 1) < 1e-9);
    }
    assert.ok(ease.outCubic(0.5) > 0.5); // outCubic front-loads
  });

  test('spinnerFrame cycles deterministically', () => {
    assert.equal(spinnerFrame('dots', 0), spinners.dots[0]);
    assert.equal(spinnerFrame('dots', spinners.dots.length), spinners.dots[0]);
    assert.equal(spinnerFrame('nope', 1), spinners.dots[1]); // fallback set
  });

  test('progressFrame clamps out-of-range p', () => {
    assert.equal(progressFrame(-1, 4), '░'.repeat(4));
    assert.equal(progressFrame(2, 4), '█'.repeat(4));
    assert.equal(progressFrame(0.5, 4), '██░░');
  });

  test('runFrameLoop: no-motion → single static call, no timer leak', () => {
    forceTty({ motion: false });
    let calls = 0;
    const h = runFrameLoop(() => { calls += 1; });
    assert.equal(calls, 1);
    h.stop(); // must be safe to call twice
    h.stop();
  });

  test('runFrameLoop: motion on → frames until false, stop() clears', async () => {
    forceTty({ motion: true });
    let calls = 0;
    const h = runFrameLoop(() => {
      calls += 1;
      return calls < 3 ? undefined : false; // stop after 3rd
    }, { fps: 100 });
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(calls >= 3, `calls=${calls}`);
    h.stop();
    const frozen = calls;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(calls, frozen); // no frames after stop
  });

  test('delay() resolves immediately without motion', async () => {
    forceTty({ motion: false });
    const t0 = Date.now();
    await delay(500);
    assert.ok(Date.now() - t0 < 100);
  });
});

describe('tui/banner', () => {
  afterEach(restoreTty);

  test('banner contains FOXFORGE wordmark + version, color on', () => {
    forceTty({ color: true });
    const b = banner({ version: '8.0.0' });
    assert.match(b, /███████╗/);
    assert.match(b, /FORGE/);
    assert.match(b, /8\.0\.0/);
    assert.ok(b.includes('\x1b[')); // colored
  });

  test('banner stable width under NO_COLOR', () => {
    forceTty({ color: false });
    const b = banner();
    const logoRows = b.split('\n').slice(0, 6);
    const widths = new Set(logoRows.map(visibleLen));
    assert.equal(widths.size, 1, `logo ragged: ${[...widths]}`);
    assert.ok(!b.includes('\x1b'));
  });

  test('banner shimmer returns Anim when motion allowed', () => {
    forceTty({ motion: true });
    const a = banner({ shimmer: true });
    assert.ok(a instanceof Anim);
    assert.ok(a.loop);
  });

  test('banner shimmer → static string when motion off', () => {
    forceTty({ motion: false });
    const b = banner({ shimmer: true });
    assert.equal(typeof b, 'string');
    assert.match(b, /███████╗/);
  });

  test('activatePanel — all 6 phases render with title + stable width', () => {
    forceTty({ color: true });
    for (const phase of ['idle', 'typing', 'validating', 'bound', 'error', 'keyless']) {
      const p = activatePanel({ phase, key: 'FF2-ABCDEFGH12345678-90ABCDEF12345678', message: 'm' });
      const rows = p.split('\n');
      const widths = new Set(rows.map(visibleLen));
      assert.equal(widths.size, 1, `phase ${phase} ragged`);
      assert.match(rows[0], /ACTIVATE|KEYLESS/);
    }
  });

  test('activatePanel shows masked key, never full key in frame', () => {
    forceTty({ color: true });
    const full = 'FF2-ABCDEFGH12345678-90ABCDEF12345678';
    const p = activatePanel({ phase: 'typing', key: full });
    assert.ok(!p.includes(full), 'full key must not render');
    assert.match(p, /FF2-ABCD…5678/);
  });

  test('activatePanel error phase uses red accent marker', () => {
    forceTty({ color: true });
    const p = activatePanel({ phase: 'error', message: 'bad sig' });
    assert.match(p, /✘/);
    assert.match(p, /bad sig/);
  });

  test('shakeFrames finite + returns original at end', () => {
    const s = shakeFrames('ERROR');
    assert.ok(s instanceof Anim);
    assert.equal(s.staticFrame(), 'ERROR');
    s.frameAt(0);
    assert.equal(s.done, false);
    s.frameAt(9999); // past dur=300
    assert.equal(s.done, true);
  });

  test('successBanner celebration strip', () => {
    forceTty({ color: true });
    const b = successBanner(['device bound']);
    assert.match(b, /ACTIVATED/);
    assert.match(b, /\*·\.··\.·\*/);
    assert.match(b, /device bound/);
  });
});

/* ── P8.8 / G — snapshot output (pinned TTY): golden layout, SGR-stripped ── */
describe('tui/snapshot (pinned TTY)', () => {
  afterEach(restoreTty);

  const GOLDEN_BOX = [
    '┌─ SNAPSHOT ─────────────────┐',
    '│ alpha                      │',
    '│ beta line                  │',
    '└────────────────────────────┘',
  ].join('\n');

  const GOLDEN_BANNER = [
    ' ███████╗ ██████╗ ███████╗ ██████╗██╗  ██╗',
    ' ██╔════╝██╔═══██╗██╔════╝██╔════╝╚██╗██╔╝',
    ' █████╗  ██║   ██║█████╗  ██║      ╚███╝  ',
    ' ██╔══╝  ██║   ██║██╔══╝  ██║      ██╔██╗ ',
    ' ██║     ╚██████╔╝██║     ╚██████╗██╔╝ ██╗',
    ' ╚═╝      ╚═════╝ ╚═╝      ╚═════╝╚═╝  ╚═╝',
    '  FORGE · secure by default · 8.0.0',
  ].join('\n');

  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

  test('box golden — fixed width 40, layout byte-exact (color on)', () => {
    forceTty({ color: true });
    const out = box('SNAPSHOT', ['alpha', 'beta line'], { width: 40, accent: PALETTE.peach });
    assert.equal(strip(out), GOLDEN_BOX, 'box layout drifted from golden');
    assert.equal(visibleLen(out.split('\n')[0]), visibleLen(GOLDEN_BOX.split('\n')[0]),
      'visible width must match golden regardless of SGR');
  });

  test('box golden under NO_COLOR — byte-identical plain output', () => {
    forceTty({ color: false });
    const out = box('SNAPSHOT', ['alpha', 'beta line'], { width: 40, accent: PALETTE.peach });
    assert.equal(out, GOLDEN_BOX, 'NO_COLOR output must equal the golden layout');
    assert.doesNotMatch(out, /\x1b\[/, 'no escape sequences when color off');
  });

  test('banner golden — version line pinned, SGR-stripped', () => {
    forceTty({ color: true });
    const out = banner({ version: '8.0.0', shimmer: false });
    assert.equal(strip(out), GOLDEN_BANNER, 'banner art drifted from golden');
  });

  test('banner under NO_COLOR — byte-identical to stripped golden', () => {
    forceTty({ color: false });
    const out = banner({ version: '8.0.0', shimmer: false });
    assert.equal(out, GOLDEN_BANNER);
    assert.doesNotMatch(out, /\x1b\[/);
  });
});
