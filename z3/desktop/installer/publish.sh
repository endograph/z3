#!/usr/bin/env bash
# publish.sh <folder> <notes.md> [--draft]: make a build from build.mjs --signed a tagged release on
# GitHub, where Z3's download links and its own updates find it. Everyone's Mac app updates to it.
# A draft is visible to the repository's admins only. Publish it with the command this prints.
set -euo pipefail
usage="usage: publish.sh <folder from build.mjs> <notes.md, what is new for users> [--draft]"
folder="${1:?$usage}"
notes="${2:?$usage}"
[ "${3:---draft}" = --draft ] || { echo "unknown option: $3" >&2; exit 2; }
grep -q '[^[:space:]]' "$notes" || { echo "$notes is empty" >&2; exit 2; }
notes="$(cat "$notes")"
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
  # A test build can look elsewhere for updates, and its users would never leave it.
  for line in "provider: github" "owner: endograph" "repo: z3"; do
    grep -qxF "$line" "$app/Z3.app/Contents/Resources/app-update.yml" \
      || { echo "$zip does not update from $repository" >&2; exit 1; }
  done
  rm -rf "$app"
done
case "$(gh api "repos/$repository/compare/main...$commit" --jq .status || true)" in
  identical|behind) ;;
  *) echo "$commit is not on GitHub's main; push it first" >&2; exit 1 ;;
esac
latest="$(gh api "repos/$repository/releases/latest" --jq .tag_name)"
if [[ "$latest" == *-z3.* && "$(printf '%s\n' "v$version" "$latest" | sort -V | tail -n 1)" = "$latest" ]]; then
  echo "$version is not higher than $latest, so nobody would update to it" >&2
  exit 1
fi
# --latest, because GitHub's own guess compares versions, and Z3's first ones were 2026.….
gh release create "v$version" --repo "$repository" --target "$commit" --title "Z3 $version" \
  --notes "$notes

---

Z3 for Macs with Apple silicon. Open Z3-arm64.dmg to install it.

Z3 is an unofficial fork of T3 Code. It is not made, endorsed or supported by T3 Tools Inc." \
  "${3:---latest}" -- *.dmg *.zip *.blockmap latest-mac.yml SHA256SUMS ${servers[@]+"${servers[@]}"}
[ -z "${3:-}" ] || echo "publish it: GH_TOKEN=\$(gh auth token -u ${repository%/*}) gh release edit v$version --repo $repository --draft=false --latest"
