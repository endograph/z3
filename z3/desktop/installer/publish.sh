#!/usr/bin/env bash
# publish.sh <folder> [--draft]: put a build from build.mjs --signed on GitHub Releases, where Z3's
# download links and its own updates find it. A draft is visible to the repository's admins only.
set -euo pipefail
folder="${1:?usage: publish.sh <folder from build.mjs> [--draft]}"
[ "${2:---draft}" = --draft ] || { echo "unknown option: $2" >&2; exit 2; }
repository=endograph/z3
# gh may be signed in to several accounts, and only the owner's can publish here.
GH_TOKEN="${GH_TOKEN:-$(gh auth token -u "${repository%/*}")}"
export GH_TOKEN
verify="$(cd "$(dirname "$0")/../../server" && pwd)/verify.mjs"
cd "$folder"
shasum -a 256 --check --quiet SHA256SUMS
version="$(sed -n 's/^version: //p' latest-mac.yml)"
commit="$(cat commit)"
servers=()
if [ -e server-release ] || [ -e z3-server.json ] || [ -e install-z3.sh ] || [ -n "${Z3_SERVER_PUBLIC_KEY:-}" ]; then
  node "$verify" "$version" "$commit" "$(cat server-release)"
  servers=(install-z3.sh z3-server.json "z3-server-$version-darwin-arm64.tar.gz" "z3-server-$version-linux-arm64.tar.gz" "z3-server-$version-linux-x64.tar.gz")
fi
for zip in "Z3-$version-"*.zip; do
  app="$(mktemp -d)"
  ditto -x -k "$zip" "$app"
  # An app without Apple's approval opens on no other Mac, and updates to it fail.
  xcrun stapler validate -q "$app/Z3.app"
  rm -rf "$app"
done
gh api --silent "repos/$repository/commits/$commit" || { echo "push $commit first" >&2; exit 1; }
gh release create "v$version" --repo "$repository" --target "$commit" --title "Z3 $version" \
  --notes "Z3 for Macs with Apple silicon. Open Z3-arm64.dmg to install it.

Z3 is an unofficial fork of T3 Code. It is not made, endorsed or supported by T3 Tools Inc." \
  ${2:+"$2"} -- *.dmg *.zip *.blockmap latest-mac.yml SHA256SUMS ${servers[@]+"${servers[@]}"}
