# CLAUDE.md — standing instructions for every session

##0. Skills first (mandatory)

```bash
bash scripts/install-skills.sh   # idempotent; network only if sources missing
```

Then **actually use** the skills — see `docs/SKILLS.md` for the full manifest
and the per-task mapping. Highlights:

- UI/design → `impeccable`, `taste-skill`, `design-taste-frontend`, `uix-*`,
  `vercel-web-design-guidelines`. Run their gates (`detect`, `copy-lint`) before
  claiming done. If a browser gate cannot run in this sandbox, report
  `GATE: ERROR` honestly — never fake results.
- New logic → `test-driven-development` (red→green) + `systematic-debugging`.
- Performance → `golang-*`/`ll-*` principles; verify with `npm run bench` and
  `npm run test:load`. Go/Rust components only if a toolchain exists **and**
  a benchmark proves a win (repo rule: ship bench-winners only).

##1. Brand & product (user rules outrank any skill)

- **FOXFORGE** everywhere; CLI `foxforge`; protocol FF1.
- Palette = Catppuccin Mocha: peach `#fab387`, mauve `#cba6f7`, base `#1e1e2e`
  (skills say "reduce mauve on metric values" — brand still wins when they conflict).
- Logo `panel/assets/logo-fox.png` (favicon-64 fallback).
- Languages: Lua/LuaU, Rust, Go, Node.js. Bun primary, Node ≥20 floor.
- Zero-cost infra only (Render/Docker free). Never introduce paid services.

##2. Security posture (max-security first)

- Threat model = real crackers. Parameterized SQL only; uniform errors
  `{error:'CODE'}` (no message leak); strict Origin gate on state changes;
  rate limits on every mutating route; never log secrets/tokens.
- Audit chain = HMAC-keyed; any new admin action must `audit.record(...)`.
- Budgets never regress: API p95 ≤5ms, server RSS ≤120MB, build queue must
  not block validation. `npm test` and `npm run test:load` must stay green.

##3. Working agreement

- Answer in **Vietnamese** (code/comments/commit messages in English).
- TDD for new behavior: write the failing test first, then green, then full suite.
- Run gates before "done": `node --check` on touched JS, `npx impeccable detect <dir>`,
  `node ~/.claude/skills/design-taste-frontend/scripts/copy-lint.mjs <html> --kind software`,
  `npm test`, `npm run test:load`.
- Commit per logical unit with an explanatory message; push the session branch.
- Standing budget rule: server free tier → never overload; batch, cache, rate-limit.
