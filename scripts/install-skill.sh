#!/bin/sh
# Link the mc (Meeting Copilot) skill into ~/.claude/skills so every Claude Code session can use it.
set -e
src="$(cd "$(dirname "$0")/../skill/mc" && pwd)"
dest="${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}/mc"
mkdir -p "$(dirname "$dest")"
if [ -e "$dest" ] && [ ! -L "$dest" ]; then
  echo "$dest exists and isn't a link; leaving it alone." >&2
  exit 1
fi
ln -sfn "$src" "$dest"
echo "Linked $dest -> $src"
