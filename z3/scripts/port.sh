#!/usr/bin/env bash
# Rehearse a release rebase in a separate worktree. Never move main or deploy.
set -euo pipefail

V="${1:?usage: port.sh V}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$ ]] || {
  echo "port: expected a release version without the v prefix" >&2
  exit 1
}
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
BUILD="${V##*.}"
BRANCH="nightly/$BUILD"
TREE="${Z3_PORT_TREE:-$ROOT/../z3-nightly-$BUILD}"
cd "$ROOT"

if git show-ref -q --verify "refs/heads/$BRANCH"; then
  echo "port: $BRANCH already exists" >&2
  exit 1
fi
# A Z3 checkout is based on an upstream release tag. Ignore deployment tags.
BASE="$(git describe --first-parent --tags --match 'v[0-9]*' --abbrev=0 refs/heads/main)"
git fetch -q upstream "refs/tags/v$V:refs/tags/v$V"
git worktree add --no-track -b "$BRANCH" "$TREE" refs/heads/main
echo "port: rebasing $BRANCH from $BASE to v$V in $TREE"
if ! git -C "$TREE" rebase --onto "refs/tags/v$V" "refs/tags/$BASE"; then
  echo "port: inspect git status in $TREE. Resolve conflicts there and run git rebase --continue." >&2
  exit 3
fi
echo "port: typecheck and verify $BRANCH before promotion (z3/docs/patches.md)."
