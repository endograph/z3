#!/usr/bin/env bash
# Build Z3 for TestFlight: archive it, export the .ipa, upload it.
#
#   z3-testflight.sh archive [--tree DIR] [--unsigned] [--provision] [--fast]
#   z3-testflight.sh export [--provision]
#   z3-testflight.sh upload [--provision]
#
# archive    Expo prebuild, pods and a Release archive (Z3.xcarchive).
#            --unsigned skips signing, to check a build without an Apple
#            identity. It can't be exported.
# export     Z3.xcarchive to export/Z3.ipa, signed for App Store Connect.
# upload     Validate that .ipa and send it to App Store Connect.
#
# --provision lets Xcode register the bundle id and make certificates and
# profiles. Without it, signing uses only what this Mac already has.
#
# The App Store Connect key is optional. Without one, --provision and upload use
# the Apple Account signed in to Xcode, and upload signs the archive itself, so
# export isn't needed first.
#
# From z3/.env (z3/.env.example lists them): Z3_APPLE_TEAM_ID,
# Z3_TESTFLIGHT_BUNDLE_ID, and optionally the key's path, id and issuer. Z3_TESTFLIGHT_VERSION and Z3_TESTFLIGHT_BUILD override the version and
# build number. The build number defaults to the UTC time, because App Store
# Connect wants a higher one for every upload.
#
# The tree is a `pnpm install`ed checkout of main, with nothing to cherry-pick:
# archive gives it Z3's name and artwork (brand/brand.mjs). Its .env must be empty: T3's .env.example turns on T3
# Connect and crash reports to T3, and archive stops if either is configured.
# The last --tree is remembered.
#
# Push, widgets, the share extension, Sign in with Apple and T3's associated
# domains are left out (T3CODE_IOS_PERSONAL_TEAM=1), and so are Expo's updates.
# Z3_JOIN_HOST and Z3_SHARED_HOST in .env reach app.config.ts for invitation links.
#
# State, apart from the phone build's: ~/.t3/z3-testflight/. Heavy steps run
# niced; --fast runs them at normal priority. Reuse one tree for every release:
# Xcode's caches are keyed by path, so a new folder compiles everything again.
set -euo pipefail

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)/z3"
config="$ROOT/brand/config.mjs"
branding_dir="$(node "$config" directory)"
export Z3_BRANDING_DIR="$branding_dir"
brand="$(node "$config" state)"
STATE="$HOME/.t3/$brand-testflight"
product="$(node "$config" artifact)"
ARCHIVE="$STATE/$product.xcarchive"
EXPORT="$STATE/export"
DD="$STATE/dd"
die() { echo "z3-testflight: $1" >&2; exit "${2:-1}"; }

MODE="${1:-}"
[ $# -gt 0 ] && shift
case "$MODE" in
  archive|export|upload) ;;
  -h|--help) sed -n '2,/^set -euo/{/^set -euo/d;p;}' "$0"; exit 0 ;;
  *) die "use archive, export or upload (--help explains them)" 2 ;;
esac
TREE="$(cat "$STATE/tree" 2>/dev/null || true)"
SIGN=1 PROVISION=0 FAST=0
while [ $# -gt 0 ]; do
  case "$1" in
    --tree) TREE="${2:?--tree needs a directory}"; shift ;;
    --unsigned) SIGN=0 ;;
    --provision) PROVISION=1 ;;
    --fast) FAST=1 ;;
    *) die "unknown option '$1'" 2 ;;
  esac
  shift
done

# What the environment already sets wins over .env.
bundle_id="${Z3_TESTFLIGHT_BUNDLE_ID:-}" version="${Z3_TESTFLIGHT_VERSION:-}" build="${Z3_TESTFLIGHT_BUILD:-}"
[ -f "$ROOT/.env" ] || die "no $ROOT/.env; copy .env.example"
# shellcheck disable=SC1091
. "$ROOT/.env"
if [ "$brand" = z3 ]; then
  bundle_id="${bundle_id:-${Z3_TESTFLIGHT_BUNDLE_ID:-}}"
else
  bundle_id="$(node "$config" testflight)"
fi
version="${version:-${Z3_TESTFLIGHT_VERSION:-}}"
build="${build:-${Z3_TESTFLIGHT_BUILD:-$(date -u +%Y%m%d%H%M)}}"
mkdir -p "$STATE"
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer

# nice, not taskpolicy -b: that keeps a build off the performance cores altogether.
bg() { if [ "$FAST" = 1 ]; then "$@"; else nice -n 10 "$@"; fi; }
t0=$(date +%s)
elapsed() { echo "$(( $(date +%s) - t0 ))s"; }
plist() { /usr/libexec/PlistBuddy -c "Print :$2" "$1"; }
need_key() {
  : "${Z3_ASC_KEY_PATH:?set in .env}" "${Z3_ASC_KEY_ID:?set in .env}" "${Z3_ASC_ISSUER_ID:?set in .env}"
  [ -f "$Z3_ASC_KEY_PATH" ] || die "Z3_ASC_KEY_PATH isn't a file"
}
provisioning=()
if [ "$PROVISION" = 1 ]; then
  provisioning=(-allowProvisioningUpdates)
  if [ -n "${Z3_ASC_KEY_PATH:-}" ]; then
    need_key
    provisioning+=(-authenticationKeyPath "$Z3_ASC_KEY_PATH"
      -authenticationKeyID "$Z3_ASC_KEY_ID" -authenticationKeyIssuerID "$Z3_ASC_ISSUER_ID")
  fi
fi

archive() {
  local app signing ws scheme
  [ -n "$TREE" ] && [ -d "$TREE/apps/mobile" ] || die "no source tree; pass --tree DIR"
  [ -n "$bundle_id" ] || die "set Z3_TESTFLIGHT_BUNDLE_ID in .env"
  if [ "$SIGN" = 1 ]; then
    signing=(DEVELOPMENT_TEAM="${Z3_APPLE_TEAM_ID:?set in .env}" CODE_SIGN_STYLE=Automatic)
  else
    signing=(CODE_SIGNING_ALLOWED=NO)
  fi
  TREE="$(cd "$TREE" && pwd)"
  echo "$TREE" > "$STATE/tree"
  echo "tree: $TREE"

  export APP_VARIANT=production T3CODE_IOS_PERSONAL_TEAM=1 \
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID="$bundle_id" \
    T3CODE_IOS_BUILD_NUMBER="$build" T3CODE_MOBILE_UPDATES_ENABLED=0 \
    EXPO_NO_GIT_STATUS=1 CI=1 \
    Z3_JOIN_HOST="${Z3_JOIN_HOST:-}" Z3_SHARED_HOST="${Z3_SHARED_HOST:-}" \
    T3CODE_BETA_PASS_ISSUER="${T3CODE_BETA_PASS_ISSUER:-}" \
    T3CODE_BETA_PASS_PUBLIC_KEYS="${T3CODE_BETA_PASS_PUBLIC_KEYS:-}"
  [ -z "${Z3_APPLE_TEAM_ID:-}" ] || export T3CODE_APPLE_TEAM_ID="$Z3_APPLE_TEAM_ID"
  [ -z "$version" ] || export T3CODE_MOBILE_VERSION="$version"
  eval "$(fnm env --shell bash)"
  fnm use 26.13.1 >/dev/null

  # Does nothing for a tree from z3-mobile-prepare.sh.
  node "$ROOT/brand/brand.mjs" mobile "$TREE" --commit

  cd "$TREE/apps/mobile"
  npx expo config --json 2>/dev/null | python3 -c '
import json, sys
extra = json.load(sys.stdin)["extra"]
found = [name for name, value in (
    ("T3 relay", extra["relay"].get("url")),
    ("Clerk", extra["clerk"].get("publishableKey")),
    ("trace upload", extra["observability"].get("tracesToken")),
) if value]
if found: sys.exit("configured in this tree: " + ", ".join(found))
' || die "the build would talk to T3's services (or its config didn't load); empty $TREE/.env"

  bg npx expo prebuild --platform ios --no-install > "$STATE/prebuild.log" 2>&1 \
    || { tail -20 "$STATE/prebuild.log" >&2; exit 1; }
  (cd ios && bg pod install > "$STATE/pod.log" 2>&1) \
    || { tail -20 "$STATE/pod.log" >&2; exit 1; }
  ws="$(ls -d ios/*.xcworkspace | head -n1)"; scheme="$(basename "$ws" .xcworkspace)"
  rm -rf "$ARCHIVE"
  # The [@]+ form: macOS's bash 3.2 calls an empty array unset.
  bg xcodebuild archive -workspace "$ws" -scheme "$scheme" -configuration Release \
    -destination generic/platform=iOS -derivedDataPath "$DD" -archivePath "$ARCHIVE" \
    ${provisioning[@]+"${provisioning[@]}"} "${signing[@]}" \
    > "$STATE/archive.log" 2>&1 \
    || { grep -E "error:" "$STATE/archive.log" | head -20 >&2; exit 1; }
  app="$ARCHIVE/Products/Applications/$scheme.app"
  [ "$(plist "$app/Info.plist" CFBundleVersion)" = "$build" ] || die "the archive's build number isn't $build"
  node "$ROOT/brand/check.mjs" mobile "$app" --source "$TREE"
  echo "archived: $ARCHIVE, $(plist "$app/Info.plist" CFBundleShortVersionString) ($build) ($(elapsed))"
}

# export_ipa export|upload: write the .ipa, or let Xcode send it.
export_ipa() {
  [ -d "$ARCHIVE" ] || die "no archive; run archive first"
  codesign -d "$ARCHIVE"/Products/Applications/*.app 2>/dev/null \
    || die "the archive is unsigned; archive again without --unsigned"
  cat > "$STATE/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$1</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>${Z3_APPLE_TEAM_ID:?set in .env}</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>uploadSymbols</key><true/>
</dict></plist>
PLIST
  rm -rf "$EXPORT"
  bg xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportPath "$EXPORT" \
    -exportOptionsPlist "$STATE/ExportOptions.plist" \
    ${provisioning[@]+"${provisioning[@]}"} > "$STATE/export.log" 2>&1 \
    || { grep -E "error:" "$STATE/export.log" | head -20 >&2; exit 1; }
  if [ "$1" = export ]; then echo "exported: $(ls "$EXPORT"/*.ipa) ($(elapsed))"
  else echo "uploaded ($(elapsed)). App Store Connect processes it before testers see it."; fi
}

upload() {
  local ipa step
  if [ -z "${Z3_ASC_KEY_PATH:-}" ]; then export_ipa upload; return; fi
  need_key
  ipa="$(ls "$EXPORT"/*.ipa 2>/dev/null | head -n1)"
  [ -n "$ipa" ] || die "no .ipa; run export first"
  for step in --validate-app --upload-app; do
    xcrun altool "$step" -f "$ipa" -t ios --apiKey "$Z3_ASC_KEY_ID" \
      --apiIssuer "$Z3_ASC_ISSUER_ID" --p8-file-path "$Z3_ASC_KEY_PATH" \
      > "$STATE/upload.log" 2>&1 \
      || { grep -iE "error" "$STATE/upload.log" | head -20 >&2; die "$step failed; see $STATE/upload.log"; }
  done
  echo "uploaded: $ipa ($(elapsed)). App Store Connect processes it before testers see it."
}

case "$MODE" in
  archive) archive ;;
  export) export_ipa export ;;
  upload) upload ;;
esac
