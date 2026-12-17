#!/usr/bin/env bash
set -euo pipefail

# Links omp/skills into ~/.cursor/skills (Cursor IDE and Cursor CLI).
# cursor/dot-cursor/skills, when present, overlays a same-named skill.
# Do not target ~/.cursor/skills-cursor: Cursor reserves that for built-ins.
#
# NOTE: the destination is ~/.cursor/skills, Cursor's *personal* skills dir.
# Do not target ~/.cursor/skills-cursor: Cursor reserves that for its own
# built-in skills and prunes anything it did not put there.

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CURSOR_SKILLS="$ROOT/cursor/dot-cursor/skills"
DEST="$HOME/.cursor/skills"

mkdir -p "$DEST"

# Prune stale links: drop any symlink in DEST whose target no longer exists
# (e.g. a skill that was deleted/renamed in the source tree).
find "$DEST" -maxdepth 1 -type l ! -exec test -e {} \; -print0 2>/dev/null |
while IFS= read -r -d '' dangling; do
  rm -f "$dangling"
  echo "pruned stale link $(basename "$dangling")"
done

link_tree() {
  local root="$1" label="$2" skip="${3:-}"
  [ -d "$root" ] || return 0
  find "$root" -name SKILL.md -not -path '*/node_modules/*' -not -path '*/deprecated/*' -print0 |
  while IFS= read -r -d '' skill_md; do
    src="$(dirname "$skill_md")"
    name="$(basename "$src")"
    # Optional name to skip so a skill is not linked twice.
    if [ -n "$skip" ] && [ "$name" = "$skip" ]; then
      if [ -L "$DEST/$name" ]; then rm -f "$DEST/$name"; fi
      continue
    fi
    target="$DEST/$name"

    if [ -e "$target" ] && [ ! -L "$target" ]; then
      rm -rf "$target"
    fi

    ln -sfn "$src" "$target"
    echo "linked $name -> $src${label:+  ($label)}"
  done
}

link_tree "$ROOT/omp/skills" ""
link_tree "$CURSOR_SKILLS" "cursor override"
