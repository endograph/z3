#!/usr/bin/env bash
# Make the source tree for a Z3 (iOS) build of T3 version V, ready for
# z3-mobile-build.sh:
#
#   z3-mobile-prepare.sh V [--force]
#
# - a detached worktree of this repo at nightly/<build>, the stack ported to V
#   (scripts/port.sh), at ~/.t3/scratch/mobile-<build>. It includes the desktop
#   and server patches; mobile-bots builds on them;
# - .env from .env.example, and `pnpm install`.
#
# On success the tree's path goes into ~/.t3/z3/tree, which z3-mobile-build.sh
# uses as its default. --force deletes an existing tree and starts again.
#
# Exit codes: 0 ready, 1 failure, 3 V has no ported stack.
set -euo pipefail

V="${1:?usage: z3-mobile-prepare.sh V [--force]}"
FORCE=0
[ "${2:-}" = "--force" ] && FORCE=1

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATE="$HOME/.t3/z3"
BUILD="${V##*.}"
TREE="$HOME/.t3/scratch/mobile-$BUILD"
mkdir -p "$STATE"

if ! git -C "$ROOT" show-ref -q --verify "refs/heads/nightly/$BUILD"; then
  echo "z3-mobile-prepare: no branch nightly/$BUILD; port the stack first: scripts/port.sh $V" >&2
  exit 3
fi

if [ -e "$TREE" ]; then
  if [ "$FORCE" = 1 ]; then
    git -C "$ROOT" worktree remove --force "$TREE" 2>/dev/null || rm -rf "$TREE"
    git -C "$ROOT" worktree prune
  else
    echo "z3-mobile-prepare: $TREE exists; --force deletes and remakes it" >&2
    exit 1
  fi
fi

git -C "$ROOT" worktree add -q --detach "$TREE" "nightly/$BUILD"

cp "$TREE/.env.example" "$TREE/.env"
eval "$(fnm env --shell bash)"
fnm use 26.13.1 >/dev/null
(cd "$TREE" && taskpolicy -b npx --yes pnpm@12.14.0 install --frozen-lockfile \
  --config.minimum-release-age=0 > "$STATE/pnpm-install.log" 2>&1) \
  || { tail -20 "$STATE/pnpm-install.log" >&2; exit 1; }

echo "$TREE" > "$STATE/tree"
echo "ready: $TREE (now z3-mobile-build.sh's default tree)"
