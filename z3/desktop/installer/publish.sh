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
config="$(dirname "$0")/../../brand/config.mjs"
[ "$(node "$config" publisher)" = github ] || {
  echo "This brand uses a public HTTPS feed. Refusing to publish it to GitHub." >&2
  exit 1
}
repository="$(node "$config" repository)"
name="$(node "$config" name)"
artifact="$(node "$config" artifact)"
notice="$(node "$config" notice)"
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
for zip in "$artifact-$version-"*.zip; do
  app="$(mktemp -d)"
  ditto -x -k "$zip" "$app"
  # An app without Apple's approval opens on no other Mac, and updates to it fail.
  xcrun stapler validate -q "$app/$name.app"
  # A test build can look elsewhere for updates, and its users would never leave it.
  for line in "provider: github" "owner: ${repository%/*}" "repo: ${repository#*/}"; do
    grep -qxF "$line" "$app/$name.app/Contents/Resources/app-update.yml" \
      || { echo "$zip does not update from $repository" >&2; exit 1; }
  done
  rm -rf "$app"
done
# gh may be signed in to several accounts. The owner can be an organization, so ask which may publish.
if [ -z "${GH_TOKEN:-}" ]; then
  for account in $(gh auth status --json hosts --jq '.hosts["github.com"][].login'); do
    token="$(gh auth token -u "$account")" || continue
    [ "$(GH_TOKEN="$token" gh api "repos/$repository" --jq .permissions.push || true)" = true ] || continue
    GH_TOKEN="$token" publisher="$account"
    break
  done
  [ -n "${GH_TOKEN:-}" ] || { echo "no account in gh can publish to $repository" >&2; exit 1; }
fi
export GH_TOKEN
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
gh release create "v$version" --repo "$repository" --target "$commit" --title "$name $version" \
  --notes "$notes

---

$name for Macs with Apple silicon. Open $artifact-arm64.dmg to install it.

$notice" \
  "${3:---latest}" -- *.dmg *.zip *.blockmap latest-mac.yml SHA256SUMS ${servers[@]+"${servers[@]}"}
[ -z "${3:-}" ] || echo "publish it: GH_TOKEN=\$(gh auth token -u ${publisher:-<account>}) gh release edit v$version --repo $repository --draft=false --latest"
