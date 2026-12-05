# FOXFORGE skill manifest (source of truth)

Every session **must** run `bash scripts/install-skills.sh` first (idempotent,
network only when a source is missing), then *use* the skills — installing
without applying them violates this manifest.

## Sources (user-mandated, do not drop)

| Family | GitHub source | Namespace in `~/.claude/skills/` | Count |
|---|---|---|---|
| Superpowers (TDD, debugging, plans) | [obra/superpowers-marketplace](https://github.com/obra/superpowers-marketplace) → [obra/superpowers](https://github.com/obra/superpowers) | *(no prefix)* `test-driven-development`, `systematic-debugging`, `brainstorming`, … | 15 |
| Low-level / performance | [mohitmishra786/low-level-dev-skills](https://github.com/mohitmishra786/low-level-dev-skills) | `ll-*` (io-uring, allocators, cacheline, …) | 150 |
| Go (when toolchain exists) | [spf13/go-skills](https://github.com/spf13/go-skills) | `spf13-*` | 7 |
| Go patterns | [samber/cc-skills-golang](https://github.com/samber/cc-skills-golang) | `golang-*` (benchmark, concurrency, …) | 46 |
| Design QA / process | [pbakaus/impeccable](https://github.com/pbakaus/impeccable) | `impeccable` | 1 |
| UI/UX depth | [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | `uix-*` (design, design-system, ui-styling, …) | 7 |
| Framework/deploy guidance | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) | `vercel-*` (web-design-guidelines, react-*, vercel-optimize, …) | 9 |
| Taste (copy, visual taste) | [leonxlnx/taste-skill](https://github.com/leonxlnx/taste-skill) | `taste-skill` (+ legacy `taste`, `design-taste-frontend`) | 1 |

Total after install: **~564 skills**.

## When to apply (standing rule)

- **Any UI/design work** → `impeccable` (audit/shoot/detect gates) · `taste-skill` /
  `design-taste-frontend` (copy-lint, taste rules) · `uix-*` · `vercel-web-design-guidelines`
  · brand rules in `CLAUDE.md` beat skill defaults (user > skill).
- **Any new logic** → `test-driven-development` (red→green) + `systematic-debugging`.
- **Any performance claim** → `golang-benchmark` / `ll-*` principles + repo `npm run bench`
  and `npm run test:load` (budgets §2.3). Go/Rust code only when a toolchain
  exists **and** a benchmark wins (repo rule: only ship bench-winners).
- **Planning/large tasks** → `brainstorming`, `executing-plans`, `subagent-driven-development`.
- **Before claiming done** → impeccable `detect` + taste `copy-lint` + full `npm test`.

## Persistence model

- `.skills/` (repo, gitignored) = vendored clones → survives with the workspace.
- `~/.claude/skills/` = symlinks → what agents actually load.
- `scripts/install-skills.sh` + this manifest + `CLAUDE.md` = committed to
  GitHub, so any fresh clone/chat rebuilds everything with one command.
