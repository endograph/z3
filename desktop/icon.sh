#!/usr/bin/env bash
# icon.sh <out dir>: compile Z3's icon (the iOS one, from the patch stack) for macOS. Needs Xcode.
set -euo pipefail
out="${1:?usage: icon.sh <out dir>}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git -C "$root" archive "${Z3_STACK:-current}" assets/foxnet/z3/app-icon.icon | tar -x -C "$work"
mkdir -p "$out"
actool "$work/assets/foxnet/z3/app-icon.icon" --app-icon app-icon --compile "$out" --platform macosx \
  --minimum-deployment-target 13.0 --output-partial-info-plist "$work/partial.plist" >/dev/null
[ -s "$out/Assets.car" ] && [ -s "$out/app-icon.icns" ]
