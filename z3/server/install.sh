#!/bin/sh
# Rendered from the verified release by release.mjs. Use only for a new installation.
set -eu
umask 077
version='@VERSION@'
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64; expected='@darwin-arm64@' ;;
  Linux-aarch64|Linux-arm64) platform=linux-arm64; expected='@linux-arm64@' ;;
  Linux-x86_64) platform=linux-x64; expected='@linux-x64@' ;;
  *) echo "@NAME@ needs Apple silicon or Linux on arm64 or x64." >&2; exit 1 ;;
esac
case "$#:${1:-}:${2:-}" in
  0::|3:--commons:--public-url) ;;
  *)
    echo "Use install-z3.sh, or for a commons: install-z3.sh --commons --public-url https://commons.example.com, with the address people open. Use --public-url auto to get one below onz3.app, which you approve in a browser. Use --public-url none if it is reached only through T3 Connect or from this machine." >&2
    exit 1 ;;
esac
base="$HOME/.@PROFILE@"
pending="$base/.@PROFILE@-installing"
request="$version ${1:-personal}"
resume=false
if [ -e "$base" ] || [ -L "$base" ]; then
  if [ -L "$base" ] || [ ! -f "$pending" ]; then
    echo "Existing @NAME@ home left alone. Use ~/.@PROFILE@/bin/t3 update for an installed service." >&2
    exit 1
  fi
  if [ -e "$base/userdata/statev2.sqlite" ] || [ -e "$base/userdata/server-runtime.json" ]; then
    echo "@NAME@ already created data. Check ~/.@PROFILE@/bin/t3 service status before recovery." >&2
    exit 1
  fi
  previous="$(cat "$pending")"
  if [ "$previous" != "$request" ]; then
    case "$platform" in
      darwin-*) unit="$HOME/Library/LaunchAgents/@APP_ID@.server.plist" ;;
      linux-*) unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/@PROFILE@-server.service" ;;
    esac
    if [ -e "$unit" ] || [ -L "$unit" ] || ! awk -v nextVersion="$version" -v mode="${1:-personal}" '
      NR != 1 || NF != 2 || $2 != mode || $1 !~ /^[0-9]+[.][0-9]+[.][0-9]+-z3[.][0-9]+[.][0-9]+$/ { exit 1 }
      { split($1, a, "[.-]"); split(nextVersion, b, "[.-]")
        for (i=1; i<=6; i++) if (a[i]+0 != b[i]+0) exit (a[i]+0 > b[i]+0)
        exit 1 }
      END { if (NR != 1) exit 1 }
    ' "$pending"; then
      echo "Retry the original verified @NAME@ installer with the original options. If a service exists, check ~/.@PROFILE@/bin/t3 service status." >&2
      exit 1
    fi
  fi
  resume=true
fi
case "$platform" in
  linux-*) systemctl --user show-environment >/dev/null || { echo "@NAME@ needs an active systemd user session." >&2; exit 1; } ;;
  darwin-*) launchctl print "gui/$(id -u)" >/dev/null || { echo "@NAME@ needs a logged-in Mac user." >&2; exit 1; } ;;
esac
tmp="$(mktemp -d "$HOME/.@PROFILE@-install.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' INT TERM HUP
archive="$tmp/server.tar.gz"
curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 --max-time 600 "https://github.com/@REPOSITORY@/releases/download/v$version/z3-server-$version-$platform.tar.gz" -o "$archive"
if command -v sha256sum >/dev/null; then actual="$(sha256sum <"$archive")"; else actual="$(shasum -a 256 <"$archive")"; fi
[ "${actual%% *}" = "$expected" ] || { echo '@NAME@ archive verification failed.' >&2; exit 1; }
mkdir "$tmp/content"
tar -xzf "$archive" -C "$tmp/content" --strip-components=1
[ -x "$tmp/content/t3" ]
# Before anything is installed, so that a wrong address leaves nothing to repair.
if [ "${1:-}" = --commons ]; then public_url="$("$tmp/content/t3" __public-url "$3")"; fi
printf '%s\n' "$version" >"$tmp/content/.install-complete"
if [ "$resume" = false ]; then mkdir "$base"; fi
printf '%s\n' "$request" >"$tmp/request"
mv "$tmp/request" "$pending"
mkdir -p "$base/runtime/versions"
runtime="$base/runtime/versions/$version"
if [ -e "$runtime" ]; then
  diff -qr "$tmp/content" "$runtime" >/dev/null || { echo 'Incomplete @NAME@ install changed. Check it before retrying.' >&2; exit 1; }
else
  mv "$tmp/content" "$runtime"
fi
export T3CODE_HOME="$base" T3CODE_INSTALL_BIN_DIR="$base/bin"
case "${public_url:-}" in
  auto|auto,*)
    # Here, where someone can still open the link. The service has nobody to ask.
    address="$("$runtime/t3" commons-address --get --base-dir "$base")"
    public_url="$address${public_url#auto}" ;;
esac
if [ "${1:-}" = --commons ]; then printf 'T3CODE_SHARED=true\nT3CODE_PUBLIC_URL=%s\n' "$public_url" >"$base/service.env"; fi
"$runtime/t3" install
"$runtime/t3" service install --base-dir "$base"
rm "$pending"
printf '%s\n' '@NAME@ installed. Add "$HOME/.@PROFILE@/bin" to PATH to use t3, or run ~/.@PROFILE@/bin/t3 update.'
if [ -n "${address:-}" ]; then echo "People open this commons at $address. To become its owner, run ~/.@PROFILE@/bin/t3 pair and open the link."; fi
