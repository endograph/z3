#!/usr/bin/env bash
# Build Z3 (our custom T3 Code iOS app) as cheaply as possible, then
# install it on your iPhone.
#
#   z3-mobile-build.sh [--tree DIR] [--native] [--fast] [--no-install] [--ota]
#   z3-mobile-build.sh --install-only [--ota]
#
# The tree is a checkout of a source branch, already `pnpm install`ed;
# `z3-mobile-prepare.sh V` makes one. Default: the tree named in
# ~/.t3/z3/tree (z3-mobile-prepare.sh writes it).
#
# The phone, Apple team, bundle id, OTA address and invitation link hosts come
# from z3/.env (z3/.env.example lists them).
#
# --install-only installs the last build (~/.t3/z3/Z3.app) without building,
# e.g. after a build that exited 69 because the phone wasn't visible.
#
# Installing: devicectl when this Mac can see the phone (same Wi-Fi or cable).
# Otherwise, or with --ota, it publishes an over-the-air install instead:
# Z3.ipa + manifest.plist + index.html in Z3_OTA_DIR, which something else has
# to serve over HTTPS at Z3_OTA_URL. Open that page in Safari on the phone and
# tap Install. The development profile must already list the phone.
#
# Two paths, chosen by Expo's native fingerprint (a hash of native modules,
# pods and app config; upstream's apps/mobile/fingerprint.config.js):
#
# - JS only (the fingerprint matches the last native build):
#   `expo export:embed --bytecode` into a copy of the last Z3.app, re-sign
#   the app with the same certificate and entitlements, install.
# - Native (fingerprint changed, no previous app, or --native): `expo
#   prebuild` without --clean, so ios/ and Xcode's derived data are reused,
#   and ccache is on, so only what changed recompiles. Then xcodebuild.
#
# Heavy steps run niced (the build Mac is also a server); --fast runs them at
# normal priority.
#
# State: ~/.t3/z3/ holds the last native fingerprint and the last app.
set -euo pipefail

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)/z3"
config="$ROOT/brand/config.mjs"
branding_dir="$(node "$config" directory)"
export Z3_BRANDING_DIR="$branding_dir"
brand="$(node "$config" state)"
STATE="$HOME/.t3/$brand"
TREE="$(cat "$STATE/tree" 2>/dev/null || true)"
FORCE_NATIVE=0 FAST=0 INSTALL=1 BUILD=1 OTA=0
while [ $# -gt 0 ]; do
  case "$1" in
    --tree) TREE="$2"; shift ;;
    --native) FORCE_NATIVE=1 ;;
    --fast) FAST=1 ;;
    --no-install) INSTALL=0 ;;
    --install-only) BUILD=0 ;;
    --ota) OTA=1 ;;
    -h|--help) sed -n '2,/^set -euo/{/^set -euo/d;p;}' "$0"; exit 0 ;;
    *) echo "z3-mobile-build: unknown option '$1'" >&2; exit 2 ;;
  esac
  shift
done

[ -n "$TREE" ] || { echo "z3-mobile-build: no tree; run z3-mobile-prepare.sh V" >&2; exit 1; }
DD="$TREE/../$(basename "$TREE")-dd"
[ -f "$ROOT/.env" ] || { echo "z3-mobile-build: no $ROOT/.env; copy .env.example" >&2; exit 1; }
# shellcheck disable=SC1091
. "$ROOT/.env"
if [ "$brand" != z3 ] || [ -z "${Z3_BUNDLE_ID:-}" ]; then Z3_BUNDLE_ID="$(node "$config" ios)"; fi
product="$(node "$config" artifact)"
display_name="$(node "$config" name)"
digest="$(node "$config" digest)"
: "${Z3_PHONE_UDID:?set in .env}" "${Z3_APPLE_TEAM_ID:?set in .env}" "${Z3_BUNDLE_ID:?set in .env}"
PHONE_UDID="$Z3_PHONE_UDID"
mkdir -p "$STATE"

export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export APP_VARIANT=production T3CODE_IOS_PERSONAL_TEAM=1 \
  T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID="$Z3_BUNDLE_ID" \
  T3CODE_APPLE_TEAM_ID="$Z3_APPLE_TEAM_ID" T3CODE_MOBILE_UPDATES_ENABLED=0 \
  EXPO_NO_GIT_STATUS=1 CI=1
# For app.config.ts, and so part of the fingerprint: changing one makes a native build.
export Z3_JOIN_HOST="${Z3_JOIN_HOST:-}" Z3_SHARED_HOST="${Z3_SHARED_HOST:-}" \
  T3CODE_BETA_PASS_ISSUER="${T3CODE_BETA_PASS_ISSUER:-}" \
  T3CODE_BETA_PASS_PUBLIC_KEYS="${T3CODE_BETA_PASS_PUBLIC_KEYS:-}"
eval "$(fnm env --shell bash)"
fnm use 26.13.1 >/dev/null

# nice, not taskpolicy -b: that keeps a build off the performance cores altogether.
bg() { if [ "$FAST" = 1 ]; then "$@"; else nice -n 10 "$@"; fi; }
t0=$(date +%s)
elapsed() { echo "$(( $(date +%s) - t0 ))s"; }
OTA_DIR="${Z3_OTA_DIR:-$HOME/dev/z3-ota}"
OTA_URL="${Z3_OTA_URL:-}"
if [ "$brand" != z3 ]; then
  OTA_DIR="${OTA_DIR%/}/$brand"
  if [ -n "$OTA_URL" ]; then OTA_URL="${OTA_URL%/}/$brand"; fi
fi
publish_ota() {
  local app="$STATE/$product.app" stage
  [ -n "$OTA_URL" ] || { echo "z3-mobile-build: set Z3_OTA_URL in .env to publish over the air" >&2; exit 1; }
  [ -d "$app" ] || { echo "no build at $app" >&2; exit 1; }
  local bundle_id version build
  bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")"
  version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Info.plist")"
  build="$(date +%Y%m%d-%H%M%S)"
  stage="$(mktemp -d "$STATE/ota.XXXXXX")"
  mkdir -p "$stage/Payload" "$OTA_DIR"
  cp -R "$app" "$stage/Payload/$product.app"
  (cd "$stage" && zip -qry "$product.ipa" Payload)
  mv "$stage/$product.ipa" "$OTA_DIR/$product.ipa" && rm -rf "$stage"
  # The query string defeats iOS caching an older ipa or manifest by URL.
  cat > "$OTA_DIR/manifest.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>items</key><array><dict>
  <key>assets</key><array><dict>
    <key>kind</key><string>software-package</string>
    <key>url</key><string>$OTA_URL/$product.ipa?b=$build</string>
  </dict></array>
  <key>metadata</key><dict>
    <key>bundle-identifier</key><string>$bundle_id</string>
    <key>bundle-version</key><string>$version</string>
    <key>kind</key><string>software</string>
    <key>title</key><string>$display_name</string>
  </dict>
</dict></array></dict></plist>
PLIST
  cat > "$OTA_DIR/index.html" <<HTML
<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Install $display_name</title>
<body style="font:17px -apple-system,sans-serif;max-width:28em;margin:3em auto;padding:0 16px;text-align:center">
<h1>$display_name</h1><p>Build $build</p>
<p><a style="display:inline-block;padding:.8em 1.6em;border-radius:12px;background:#1f9d55;color:#fff;text-decoration:none;font-weight:600"
 href="itms-services://?action=download-manifest&amp;url=$OTA_URL/manifest.plist%3Fb%3D$build">Install</a></p>
</body>
HTML
  echo "OTA install ready ($(elapsed)): open $OTA_URL/ in Safari on the phone"
}
install_app() {
  if [ "$OTA" = 0 ] && xcrun devicectl list devices 2>/dev/null | grep "$PHONE_UDID" | grep -q "available"; then
    xcrun devicectl device install app --device "$PHONE_UDID" "$STATE/$product.app" | grep -E "bundleID|rror"
    echo "installed on the phone ($(elapsed))"
  else
    [ "$OTA" = 1 ] || echo "the phone isn't visible from this Mac; publishing an OTA install instead" >&2
    publish_ota
  fi
}
if [ "$BUILD" = 0 ]; then install_app; exit 0; fi
echo "tree: $TREE"

# Does nothing for a tree from z3-mobile-prepare.sh.
node "$ROOT/brand/brand.mjs" mobile "$TREE" --commit

cd "$TREE/apps/mobile"
fp="$(npx @expo/fingerprint fingerprint:generate --platform ios 2>/dev/null \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["hash"])')"
fp="$fp-$digest"
last_fp="$(cat "$STATE/native-fingerprint" 2>/dev/null || true)"
echo "fingerprint: $fp (last native build: ${last_fp:-none})"

app_out="$STATE/$product.app"

if [ "$FORCE_NATIVE" = 0 ] && [ "$fp" = "$last_fp" ] && [ -d "$app_out" ]; then
  echo "path: JS only"
  work="$(mktemp -d "$STATE/js.XXXXXX")"
  cp -R "$app_out" "$work/$product.app"
  # The export only adds images. Ones the app no longer uses would stay.
  rm -rf "$work/$product.app/assets"
  bg npx expo export:embed --platform ios --dev false --bytecode \
    --entry-file index.ts \
    --bundle-output "$work/$product.app/main.jsbundle" \
    --assets-dest "$work/$product.app" > "$work/export.log" 2>&1 \
    || { tail -20 "$work/export.log" >&2; exit 1; }
  # Same certificate (by hash, since a revoked one shares the name) and the
  # same entitlements as the last native build.
  (cd "$work" && codesign -d --extract-certificates "$app_out" 2>/dev/null)
  ident="$(openssl x509 -inform DER -in "$work/codesign0" -noout -fingerprint -sha1 \
    | sed 's/.*=//; s/://g')"
  codesign -d --entitlements :- "$app_out" > "$work/ent.plist" 2>/dev/null
  codesign -f -s "$ident" --entitlements "$work/ent.plist" "$work/$product.app"
  rm -rf "$app_out" && mv "$work/$product.app" "$app_out" && rm -rf "$work"
else
  echo "path: native"
  bg npx expo prebuild --platform ios --no-install > "$STATE/prebuild.log" 2>&1 \
    || { tail -20 "$STATE/prebuild.log" >&2; exit 1; }
  # ccache for the native compile; Expo's Podfile reads this property.
  python3 - ios/Podfile.properties.json <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d["apple.ccacheEnabled"] = "true"
json.dump(d, open(p, "w"), indent=2)
PY
  (cd ios && bg pod install > "$STATE/pod.log" 2>&1) \
    || { tail -20 "$STATE/pod.log" >&2; exit 1; }
  ws="$(ls -d ios/*.xcworkspace | head -n1)"; scheme="$(basename "$ws" .xcworkspace)"
  # The export only adds images. Ones the app no longer uses would stay.
  rm -rf "$DD/Build/Products/Release-iphoneos/$scheme.app/assets"
  bg xcodebuild -workspace "$ws" -scheme "$scheme" -configuration Release \
    -destination generic/platform=iOS -derivedDataPath "$DD" \
    -allowProvisioningUpdates DEVELOPMENT_TEAM="$Z3_APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic \
    > "$STATE/xcodebuild.log" 2>&1 \
    || { grep -E "error:" "$STATE/xcodebuild.log" | head -20 >&2; exit 1; }
  rm -rf "$app_out"
  cp -R "$DD/Build/Products/Release-iphoneos/$scheme.app" "$app_out"
  echo "$fp" > "$STATE/native-fingerprint"
fi
node "$ROOT/brand/check.mjs" mobile "$app_out" --source "$TREE"
echo "built: $app_out ($(elapsed))"

[ "$INSTALL" = 1 ] || exit 0
install_app
