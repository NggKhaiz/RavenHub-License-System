#!/usr/bin/env bash
# FOXFORGE skill installer — idempotent. Run at session start (CLAUDE.md
# mandates it). Clones the skill sources into .skills/ (workspace-persistent,
# gitignored) and symlinks each skill into ~/.claude/skills/ with a namespace
# prefix so names never collide. Needs network only when a source is missing.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
SKILLS_DIR="$REPO/.skills"
TARGET="${HOME}/.claude/skills"
mkdir -p "$SKILLS_DIR" "$TARGET"

# name_in_target|github_repo|path_inside_repo_to_root_containing_SKILL.md
# (path = directory that contains SKILL.md, or a glob parent for trees)
MANIFEST=(
  # obra superpowers marketplace → core plugin
  "superpowers|obra/superpowers|skills" # each subdir of skills/
  "impeccable|pbakaus/impeccable|.claude/skills/impeccable"
  "taste-skill|leonxlnx/taste-skill|skills/taste-skill"
  "ui-ux-pro-max|nextlevelbuilder/ui-ux-pro-max-skill|.claude/skills" # each subdir
  "agent-skills|vercel-labs/agent-skills|skills"                     # each subdir
  "cc-skills-golang|samber/cc-skills-golang|skills"                  # each subdir
  "go-skills|spf13/go-skills|."                                      # each top-level subdir
  "low-level-dev-skills|mohitmishra786/low-level-dev-skills|skills"  # each leaf
)

clone() { # clone <repo> <dst>
  local repo="$1" dst="$2"
  if [ ! -d "$dst/.git" ]; then
    echo "clone $repo → $dst"
    git clone --depth 1 "https://github.com/$repo.git" "$dst" >&2
  fi
}

link_all() { # link_all <root-containing-skill-dirs> <prefix> [depth]
  local root="$1" prefix="$2" depth="${3:-3}"
  local n=0
  while IFS= read -r sm; do
    local d leaf
    d="$(dirname "$sm")"
    leaf="$(basename "$d")"
    [ "$leaf" = "templates" ] && continue
    ln -sfn "$d" "$TARGET/${prefix}${leaf}"
    n=$((n + 1))
  done < <(find "$root" -maxdepth "$depth" -name SKILL.md -not -path "*/.git/*")
  echo "  linked $n skill(s) as ${prefix}*"
}

echo "== FOXFORGE skills install =="

clone obra/superpowers                 "$SKILLS_DIR/superpowers"
clone pbakaus/impeccable               "$SKILLS_DIR/impeccable"
clone leonxlnx/taste-skill             "$SKILLS_DIR/taste-skill"
clone nextlevelbuilder/ui-ux-pro-max-skill "$SKILLS_DIR/ui-ux-pro-max"
clone vercel-labs/agent-skills         "$SKILLS_DIR/agent-skills"
clone samber/cc-skills-golang          "$SKILLS_DIR/cc-skills-golang"
clone spf13/go-skills                  "$SKILLS_DIR/go-skills"
clone mohitmishra786/low-level-dev-skills "$SKILLS_DIR/low-level-dev-skills"

# individual skills (no prefix — already unique)
ln -sfn "$SKILLS_DIR/impeccable/.claude/skills/impeccable" "$TARGET/impeccable"
ln -sfn "$SKILLS_DIR/taste-skill/skills/taste-skill"       "$TARGET/taste-skill"

# namespaced families
link_all "$SKILLS_DIR/superpowers/skills"         ""            2
link_all "$SKILLS_DIR/ui-ux-pro-max/.claude/skills" "uix-"      2
link_all "$SKILLS_DIR/agent-skills/skills"         "vercel-"    2
link_all "$SKILLS_DIR/cc-skills-golang/skills"     "golang-"    2
link_all "$SKILLS_DIR/go-skills"                   "spf13-"     2
link_all "$SKILLS_DIR/low-level-dev-skills/skills" "ll-"        4

echo "== done: $(ls "$TARGET" | wc -l) skills in $TARGET =="
