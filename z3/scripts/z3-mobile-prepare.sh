#!/usr/bin/env bash
# Make the source tree for a Z3 (iOS) build of T3 version V, ready for
# z3-mobile-build.sh:
#
#   z3-mobile-prepare.sh V [--force]
#
# - a detached worktree of this repo at the commit the server build of V uses
#   ($Z3_STACK, else nightly/<build>, else main), at ~/.t3/scratch/mobile. Every
#   release uses this same folder, because Xcode's caches are keyed by path;
# - .env from .env.example, and `pnpm install`;
# - Z3's name and artwork (z3/brand), as a generated commit on top.
#
# On success the tree's path goes into ~/.t3/z3/tree, which z3-mobile-build.sh
# uses as its default. --force deletes an existing tree and starts again; without
# it, a tree with uncommitted work is refused.
#
# Exit codes: 0 ready, 1 failure, 3 that commit does not contain V.
set -euo pipefail

V="${1:?usage: z3-mobile-prepare.sh V [--force]}"
FORCE=0
[ "${2:-}" = "--force" ] && FORCE=1

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
config="$ROOT/z3/brand/config.mjs"
branding_dir="$(node "$config" directory)"
export Z3_BRANDING_DIR="$branding_dir"
brand="$(node "$config" state)"
STATE="$HOME/.t3/$brand"
TREE="$HOME/.t3/scratch/mobile"
if [ "$brand" != z3 ]; then TREE="$TREE-$brand"; fi
mkdir -p "$STATE"

COMMIT="$(python3 "$ROOT/z3/scripts/t3-mcp-build.py" stack "$V")" || exit 3
COMMIT="${COMMIT##* }"

if [ -e "$TREE" ] && [ "$FORCE" = 1 ]; then
  git -C "$ROOT" worktree remove --force "$TREE" 2>/dev/null || rm -rf "$TREE"
  git -C "$ROOT" worktree prune
fi
if [ -e "$TREE" ]; then
  if [ -n "$(git -C "$TREE" status --porcelain --untracked-files=no)" ]; then
    echo "z3-mobile-prepare: $TREE has uncommitted work; --force deletes and remakes it" >&2
    exit 1
  fi
  git -C "$TREE" -c core.hooksPath=/dev/null checkout -q --detach "$COMMIT"
else
  git -C "$ROOT" worktree add -q --detach "$TREE" "$COMMIT"
fi

cp "$TREE/.env.example" "$TREE/.env"
eval "$(fnm env --shell bash)"
fnm use 26.13.1 >/dev/null
(cd "$TREE" && nice -n 10 npx --yes pnpm@12.14.0 install --frozen-lockfile \
  --config.minimum-release-age=0 > "$STATE/pnpm-install.log" 2>&1) \
  || { tail -20 "$STATE/pnpm-install.log" >&2; exit 1; }

# A generated commit on top, so the tree stays clean and shows what it was made from.
node "$ROOT/z3/brand/brand.mjs" mobile "$TREE" --version "$V" --commit

echo "$TREE" > "$STATE/tree"
echo "ready: $TREE (now z3-mobile-build.sh's default tree)"
