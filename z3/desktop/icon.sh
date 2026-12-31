#!/usr/bin/env bash
# icon.sh <out dir>: compile Z3's icon (the iOS one) for macOS. Needs Xcode.
set -euo pipefail
out="${1:?usage: icon.sh <out dir>}"
root="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
if [ -n "${Z3_BRANDING_DIR:-}" ] && [ "$(node "$root/z3/brand/config.mjs" state)" != z3 ]; then
  echo "This older Mac build only supports Z3. Use z3/desktop/installer/build.mjs." >&2
  exit 1
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git -C "$root" archive "${Z3_STACK:-main}" assets/foxnet/z3/app-icon.icon \
  assets/foxnet/z3/z3-ios-1024.png | tar -x -C "$work"
mkdir -p "$out"
actool "$work/assets/foxnet/z3/app-icon.icon" --app-icon app-icon --compile "$out" --platform macosx \
  --minimum-deployment-target 13.0 --output-partial-info-plist "$work/partial.plist" >/dev/null
sips -z 512 512 "$work/assets/foxnet/z3/z3-ios-1024.png" --out "$out/icon.png" >/dev/null
[ -s "$out/icon.png" ] && [ -s "$out/Assets.car" ] && [ -s "$out/app-icon.icns" ]
