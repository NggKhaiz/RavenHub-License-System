# Panel Audit — impeccable `audit` (static pass, 2026-11-21)

> Target: `panel/` (FOXFORGE admin — **Operate mode**).
> Evidence: source inspection + `npx impeccable detect panel/` (regex) + taste
> `copy-lint`. **Rendered checks (detect http://, shot, consistency) NOT run —
> no Chrome in sandbox** (`GATE: ERROR` per taste rules). Scores below are
> static-analysis based; re-run `/impeccable audit` against a live server when
> a browser is available.

## Audit Health Score

| # | Dimension | Score | Key Finding |
|---|-----------|-------|-------------|
| 1 | Accessibility | 3 | AA static checks pass (labels/for, focus-visible, aria-live, contrast ≥4.5 after fix); rendered/keyboard pass pending browser |
| 2 | Performance | 4 | No layout thrash; composited transitions only; logo 160KB→5.3KB; CSS/JS external + cached (5m) |
| 3 | Theming | 4 | Full `:root` token system; all colors token-derived; `#11111b` literal → `var(--crust)` |
| 4 | Responsive | 3 | `min()`/`auto-fit` grid, no fixed widths, overflow guarded; **was hiding Status+actions ≤640px** → fixed; no rendered 320px proof yet |
| 5 | Implementation Integrity | 4 | `impeccable detect` = **0 anti-patterns**; coherent FOXFORGE vocabulary (pills, panels, tokens) |
| **Total** | | **18/20** | **Excellent (minor polish)** |

## Implementation Integrity Verdict

**PASS.** The panel expresses a product-specific system (Catppuccin tokens,
pill status vocabulary, table+issue-form panels) — not interchangeable with an
unrelated product. Detector: 0 anti-patterns, 0 advisories (was 2 + 1 before
the conformance pass). No misleading or decorative content; empty states teach.

## Findings (fixed this pass, with severity)

- **[P1] CSP `style-src 'unsafe-inline'`** — Location: `server/src/middleware/index.js` — Category: Integrity/Security — Impact: nullifies style-src restriction (XSS amplification) — Fix: inline `<style>` → `panel/styles.css`, CSP now `style-src 'self'` — guarded by harden test (red-green verified).
- **[P2] Status + Reset-HWID hidden on ≤640px** — Location: `panel/styles.css` media query, `app.js` rows — Category: Responsive — Impact: primary key action unreachable on phones — Fix: hide `.col-hide` (Prefix/Expires) instead of 4th column; th+td both classed.
- **[P2] 160KB logo-512 served at 44px display** — Category: Performance — Fix: brand `<img>` now `favicon-64.png` (5.3KB, same mark — verified visually).
- **[P2] No `prefers-reduced-motion`** — Category: A11y — Fix: reduce block in `styles.css` (transitions → .01ms, state still conveyed by color/border).
- **[P2] Long key strings could overflow 320px** — Category: Responsive — Fix: `td { overflow-wrap:anywhere }`.
- **[P3] Hard-coded `#11111b`** — Fix: `var(--crust)`.
- **[P3] `npm audit`: 5 vulns (1 critical `proxy-addr`, 3 high, 1 moderate)** — Category: Dependency — Fix: `npm audit fix` ×2 → **0 vulnerabilities** (express 4.22.3); suite re-run green.

## Open (environment, not code)

- **[P2] Rendered audit unavailable** — no Chrome/Chromium in sandbox → taste `GATE`, `consistency`, `shoot`, `perf` and impeccable `shot`/URL-scan cannot run. Report `GATE: ERROR` honestly; do not fake pass.
- **[P3] Radius literals** (14px/8px) could derive from a radius scale token.
- **[P3] Alpha tints** (`rgba(…,.14)`) could become `color-mix()` tokens.

## Positive findings

- One token system, one button vocabulary (primary/ghost), one pill family.
- Uniform server errors (`{error:'CODE'}`) + client `friendlyError()` map — no stack/message leaks either side.
- Refresh cookie: `HttpOnly; SameSite=Strict` (+`Secure` on https); Origin gate on all POST /api.
- Detector-clean after pass; copy-lint 0 FAIL / 0 WARN.

## Recommended actions

1. **[P2]** Re-run `/impeccable audit` + taste `gate.mjs` against a live server when Chrome exists (scores 1 & 4 likely → 4).
2. **[P3]** `/impeccable typeset`-style pass: derive radius scale token.
3. Done this pass: `/impeccable harden`-equivalent (CSP, states, a11y attrs) + `/impeccable adapt`-equivalent (mobile column fix).
