# Releasing Z3 for Mac

Everyone uses the same signed Mac app, built from source with Z3's name and icons.
If you have the [older renamed app](patches.md#the-desktop-app-z3-beside-vanilla), quit it
and replace it with the Mac release. Keep the existing profile and settings.

People on Windows and Linux use Z3 in the browser.

## Ephemeral builds and tagged releases

Most builds are ephemeral. They go to the devices, servers or TestFlight groups the maintainer names
and leave no tag, GitHub release or announcement. Install a Mac build's zip by hand and never run
`publish.sh` on it. TestFlight builds go to the internal groups.

A tagged release is for everyone, and only the maintainer starts one:

1. Pick a commit on GitHub's `main` that passes the typecheck and the server smoke test.
2. Write the notes: what changed for users since the last tagged release. `main` can be rewritten
   between releases, so run `git fetch --tags origin` and compare the files (`git diff <last tag>
   <commit>`), not the log. The app's update card shows only the first eight bullets, in order. Keep
   each on one line of at most 220 characters.
   Say in the release notes if `ORCHESTRATION_PROTOCOL_VERSION` changed since the last tag.
3. [Build and publish](#make-a-release) the Mac app. This creates the tag, and installed copies update.
4. Upload a TestFlight build of the same commit with `z3/scripts/z3-testflight.sh`. In App Store
   Connect, give it the same notes and the release's version, and add it to the external group. The phone
   app keeps T3 Code's own mobile version, and only its build number changes.
5. Move the maintainer's servers to that commit: [build it](patches.md#branches-and-builds), back up the
   database, and [update `current`](patches.md#merging-an-upstream-release) after the rollout.

## Make a release

For a combined app and server release, follow [the server release guide](server-release.md) first.
Use its build command with `--servers` and keep the public key set when publishing.
The commands below also support a Mac-only build before the first combined release.

```sh
APPLE_KEYCHAIN_PROFILE=z3-notary node z3/desktop/installer/build.mjs --signed --ref main
z3/desktop/installer/publish.sh z3/private/desktop/<version> <notes.md>
```

The first command prints the version and the folder. It asks Apple to approve the app,
checks the result and writes `SHA256SUMS`. The second one tags the commit and uploads the folder to
GitHub Releases with the notes. From then on it is public, and installed copies update to it. Add
`--draft` to upload without that, then publish the draft with the command it prints. It refuses a
build that looks elsewhere for updates or isn't higher than the latest release.

To try a build without signing it, leave out `--signed`. Such an app opens only on the Mac that
built it.

To take a release back, publish a newer one. Deleting a release stops new downloads, but copies that
already updated stay on it, and an update never goes to a lower version.

## Other brands

Use the same [branding folder](patches.md#name-and-artwork) for the build and the publisher.
By default the Mac app follows the folder's GitHub repository. To host Mac updates yourself, set
`"desktopReleaseUrl": "https://downloads.example.com/mac/"` in `brand.json`. Serve the download
page there and put `latest-mac.yml`, the DMGs, ZIPs and blockmaps beside it. Keep the filenames
and upload the manifest last. The address must work without sign-in, credentials or a query string.
The local test feed still overrides it. The GitHub publisher refuses this mode. Standalone server
releases still use GitHub for signed archives, manifests and repairs.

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

A version is T3 Code's, then `z3`, the date and the time of the build in UTC:
`0.1.19-z3.20261231.1405`. The time has no leading zeros, so 09:05 is `905`. It is T3 Code's nightly scheme with our name, so tags never collide with
theirs. The full T3 Code version stays inside the app, where servers and clients compare it for
compatibility. Z3 updates compare the Z3 version, and a later build is always higher, tagged or not.
The tag has to be `v` and the version, or updates do not find it. Tools that look for T3 Code's
`v0.*` tags have to leave out `*-z3.*`.

Mac apps with the first versions, `2026.1229.1` to `2026.1230.7`, count these as older and never
update to them. Replace such an app once by hand. It keeps its profile and settings.

Installed copies follow GitHub's "latest" release on a single track. `publish.sh` marks it, because
GitHub's own choice would stay on the higher-numbered `2026.…` ones. Mark any other kind of release in
this repository as a prerelease, or installed copies will look for an update in it.
An old Nightly setting has no effect. Only a newer release appears in the sidebar and on the
private beta sign-in screen. You can download it and restart there without connecting to a server.

The sidebar also offers provider updates and, in combined builds, signed Z3 server updates.
The server bundled in this app always moves with the app.

## What it leaves out

T3 Connect, T3 account sign-in, telemetry, reports to the T3 team, Wrapped and T3 Code's phone apps. They
belong to T3 Tools.
