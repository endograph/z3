# Releasing Z3 for Mac

Everyone uses the same signed Mac app, built from source with Z3's name and icons.
If you have the [older renamed app](patches.md#the-desktop-app-z3-beside-vanilla), quit it
and replace it with the Mac release. Keep the existing profile and settings.

People on Windows and Linux use Z3 in the browser.

## Make a release

For a combined app and server release, follow [the server release guide](server-release.md) first.
Use its build command with `--servers` and keep the public key set when publishing.
The commands below also support a Mac-only build before the first combined release.

```sh
APPLE_KEYCHAIN_PROFILE=z3-notary node z3/desktop/installer/build.mjs --signed --ref main
z3/desktop/installer/publish.sh z3/private/desktop/<version>
```

The first command prints the version and the folder. It asks Apple to approve the app,
checks the result and writes `SHA256SUMS`. The second one uploads the folder to GitHub Releases. From
then on it is public, and installed copies update to it. Add `--draft` to upload without that, then
publish the draft on GitHub.

To try a build without signing it, leave out `--signed`. Such an app opens only on the Mac that
built it.

To take a release back, publish a newer one. Deleting a release stops new downloads, but copies that
already updated stay on it, and an update never goes to a lower version.

## Set up a Mac for it

- Rust, Xcode, `pnpm`, Node and `gh`, signed in to an account that can release.
- A Developer ID Application certificate in the login keychain. Only the Apple team's Account Holder
  can create one, and a team gets five. Keep an encrypted export: with a certificate of another
  team, installed copies refuse the update.
- An App Store Connect API key for notarization, stored in the keychain as `z3-notary`:
  `xcrun notarytool store-credentials z3-notary --key <file> --key-id <id> --issuer <id>`.

Nothing is uploaded except to Apple and GitHub, and the keys never leave the Mac.

### Macs with Intel

These are left out by default. To include them, add `--arch arm64 --arch x64` to the build. It needs
Rosetta (`softwareupdate --install-rosetta`) and `rustup target add x86_64-apple-darwin`. Once a
release had an Intel version, every later one needs it too, or Intel Macs cannot update.

## What the build does

- It clones the commit to `/private/tmp/z3-desktop-release` and passes on a fixed list of
  environment variables. T3 Code's build bakes in many others, and paths of the checkout would show
  in the app. `inspect.mjs` then searches the finished app for your home folder, email, computer
  name and every value in `z3/.env`, and stops if it finds one. The two public values of the private
  beta are the exception: the build takes them from the environment or `z3/.env`. Only the Apple team's id may appear,
  inside code signatures: every signed app shows it there, with the team's name.
- `z3/brand/brand.mjs` gives the clone Z3's name and artwork, and `check.mjs` searches what was
  built for leftovers. Every Z3 build does this; see [Name and artwork](patches.md#name-and-artwork).

## Versions

A version is the date and a number: `2026.1228.1`. T3 Code's version stays inside the app, where
servers and clients compare it for compatibility. Z3 updates compare the date version. The tag has
to be `v` and the version, or updates do not find it.

Installed copies follow GitHub's "latest" release on a single track. Mark any other kind of release
in this repository as a prerelease, or installed copies will look for an update in it.
An old Nightly setting has no effect. Only a newer release appears in the sidebar and on the
private beta sign-in screen. You can download it and restart there without connecting to a server.

The sidebar also offers provider updates and, in combined builds, signed Z3 server updates.
The server bundled in this app always moves with the app.

## What it leaves out

T3 Connect, T3 account sign-in, telemetry, reports to the T3 team, Wrapped and T3 Code's phone apps. They
belong to T3 Tools.
