#!/usr/bin/env bash
# Start (or show) the port of our stack to T3 release V:
#
#   port.sh V
#
# Fetches upstream's tag, makes branch nightly/<build> from it in the t3code/
# worktree, and cherry-picks the `current` stack onto it. On a conflict it
# stops with the pick in progress: resolve it there, `git add`, then
# `git -c core.hooksPath=/dev/null cherry-pick --continue`. docs/patches.md
# says how. It builds, pushes and deploys nothing.
#
# Exit codes: 0 every patch applied, 1 failure, 3 a pick stopped on a conflict.
set -euo pipefail

V="${1:?usage: port.sh V}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TREE="$ROOT/t3code"
BUILD="${V##*.}"
BRANCH="nightly/$BUILD"

if git -C "$ROOT" show-ref -q --verify "refs/heads/$BRANCH"; then
  echo "port: $BRANCH already exists" >&2
  exit 1
fi
if [ -n "$(git -C "$TREE" status --porcelain)" ]; then
  echo "port: $TREE has uncommitted work; commit or stash it first" >&2
  exit 1
fi

git -C "$ROOT" fetch -q upstream "refs/tags/v$V:refs/tags/v$V"
# The stack: the "foxnet: <name>" commits on top of current. awk reads to the end:
# stopping early gives git a SIGPIPE, which pipefail turns into a silent exit 141.
count="$(git -C "$ROOT" log --first-parent -n 100 --format=%s current | awk '/^foxnet: / && !below {n++; next} {below=1} END{print n+0}')"
[ "$count" -gt 0 ] || { echo "port: no stack on current" >&2; exit 1; }

export GIT_AUTHOR_NAME=foxnet GIT_AUTHOR_EMAIL=foxnet@localhost
export GIT_COMMITTER_NAME=foxnet GIT_COMMITTER_EMAIL=foxnet@localhost GIT_EDITOR=true
git -C "$TREE" -c core.hooksPath=/dev/null switch -q --no-track -c "$BRANCH" "v$V"
if ! git -C "$TREE" -c core.hooksPath=/dev/null cherry-pick "current~$count..current"; then
  echo "port: stopped on a conflict in $TREE:" >&2
  git -C "$TREE" status --short | grep -E '^(U.|.U|AA|DD) ' >&2 || true
  exit 3
fi
echo "port: $count patches on $BRANCH. Typecheck, then build (docs/patches.md)."
