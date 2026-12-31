# Z3 server releases

A standalone server runs under a per-user service on Apple silicon or on Linux with glibc, systemd and an arm64 or x64 CPU. A Mac app's own server still moves with the app. A hand-built server without the release key keeps its updater off.

## Install and update

Use the install command supplied by the release signer through a trusted channel. It checks the installer against a pinned SHA-256 before running it. The installer checks the matching platform archive and creates a new `~/.z3` home. It needs curl, tar, awk, diff, sha256sum or shasum, and a user service manager. If the first install fails before creating a database, fix the problem and rerun the same verified installer with the same options. It checks the original files before retrying. If no service definition or database exists yet, a newer verified installer can also resume the same kind of installation. Linux needs an active systemd user session. To keep it running after logout, ask the administrator to enable lingering for this account.

For a new commons, use a dedicated computer account and append `--commons --public-url https://commons.example.com`, with the address people will open, to the installer's `sh "$f"` invocation. With `--public-url auto` it gets [an address below onz3.app](../../docs/user/share-with-people.md#get-an-address-below-onz3app): it prints a link that someone must approve before it goes on, and stores the address in `service.env`. Use `--public-url none` for a commons reached only through T3 Connect or from the machine itself. The commons remembers the address, and `T3CODE_PUBLIC_URL` in `service.env` never replaces it. To change it, stop the service when nobody is working, run `~/.z3/bin/t3 serve --base-dir ~/.z3 --public-url <new address>` once, end it with Ctrl+C and start the service again. Members share the account's access to programs, files and logins. Use the existing Z3 owner pairing and invitation flow. A personal installation starts on loopback. Use `~/.z3/bin/t3 up` for network access. New installations save the selected port in `~/.z3/service.env` so direct connections survive updates. For an older service that uses an automatic port, set `T3CODE_PORT` there to the current port before restarting. If another program takes that port, free it or choose another and update saved routes.

- Put `$HOME/.z3/bin` first on PATH to use `t3`. With stock T3 installed too, use `~/.z3/bin/t3` explicitly. A stock executable cannot enforce Z3's protections.
- Run `t3 update` on a running personal service or update from its environment settings. Only the signed-in owner can update a commons through the app. The command line cannot distinguish people sharing a shell. Treat everyone with shell access as trusted, since they can also change the service files directly.
- A busy service declines a bulk update and a plain CLI request, even with `--yes`. A single in-app update for a standalone service waits. For a remote Mac app, finish work and close its terminals before trying again. Use `t3 update --when-idle` to wait from a terminal outside Z3, `t3 update --cancel` to cancel the wait or `t3 update --interrupt` to permit interruption. Close open Z3 terminals to let a waiting update proceed. The owner can cancel or explicitly interrupt from environment settings.
- The service tests the candidate against its launcher and database before switching. A failed trial restores the previous server and SQLite snapshot, including Z3 tables in that database. Files outside SQLite and external actions are outside this rollback. Keep a separate backup. The Mac app uses its existing update and recovery path.
- SSH from a Mac app built with server assets installs its matching signed server on a new host. It attaches to an existing Z3 server without replacing it. Start a stopped installation on that machine first. A Mac build without the embedded installer requires a running Z3 server and leaves stock T3 alone.
- Existing manual installations need a one-time supervised move. Identify the actual home, service account and start options. Wait for work to finish, stop the old process, back up the entire home including secrets and SQLite sidecars, and use the verified Z3 runtime with that home and the correct service environment. Check owner access, pairing, projects and history before retiring the old installation. Never run two servers against one home. The fresh installer refuses an existing Z3 home.

## Repair a stopped personal service

If a release fails after its startup trial, wait for work to finish and stop the service on its machine. Leave the service installed, even if it keeps crashing.

- On macOS run `launchctl bootout gui/$(id -u)/codes.foxnet.z3.server`.
- On Linux run `systemctl --user stop z3-server.service`.

Then run `~/.z3/bin/t3 update --repair`. The command needs the installed service definition and a readable personal Z3 database. It saves a SQLite backup under the home in a `before-repair-` directory and prints the path. It reuses the regular service installer to verify and select the latest signed build. It leaves the service stopped. Run `~/.z3/bin/t3 service restart` when ready and check `~/.z3/bin/t3 service status`.

Offline repair has no automatic trial or rollback. Keep the backup until you verify the repaired server. If startup fails again, leave the service stopped and keep the backup for recovery. Recover a commons under the owner's supervision. Never use stock T3 or run a fresh installer over an existing database.

## Build a release

Use the same [branding folder](patches.md#name-and-artwork) on the builders, signer and publisher. Use a single source commit, [version](desktop-release.md#versions) and public key on all three builders. Use the Node and pnpm versions in the root package manifest, Rust with Cargo, and the normal platform build tools. Linux builders also need patchelf, libatomic1 and dpkg. The Apple silicon builder uses Xcode. Its optional Developer ID and notarization settings are the upstream CLI archive settings.

Use one Ed25519 key for all platforms. Keep it with the release owner, outside source trees and GitHub. A separate signing machine limits the access a compromised build can get. If the signing Mac also builds the app, only run trusted code there. Verify the commit and builder outputs before approving a signature.

### Mac Keychain

Use the release owner's login keychain as the default keychain. On a **new** signing setup only, run `node z3/server/sign.mjs --create-key` once. It creates **Z3 Server Release Signing** and refuses to replace an existing item. This key is separate from Developer ID and notarization credentials.

From a trusted checkout, run these commands to verify an existing key and load its public half.

```sh
node z3/server/sign.mjs --check-key
export Z3_SERVER_PUBLIC_KEY="$(node z3/server/sign.mjs --public-key)"
```

The check signs random bytes. When you initiate a check or release, choose **Allow** once for **Z3 Server Signer**. Decline unexpected prompts. The public key can be read without approval. The Swift helper uses the login keychain's access controls and requires the Xcode command line tools.

Keep an encrypted offline backup of the signing key before the first release. For a manual backup, find the item in Keychain Access under the login keychain. Its password is the base64-encoded 32-byte seed. Save it directly into the owner's encrypted offline vault. Never put it in chat, a shell command, a build variable, or a repository. Save the public key alongside it to verify recovery. A replacement signing key needs a signed update distributing its public half before switching.

### Building and signing

Set `Z3_SERVER_PUBLIC_KEY` on every builder and the publisher. Only the public value travels to these machines. For a separate signer with an existing private PEM file, derive that same value with `openssl pkey -in "$KEY" -pubout -outform DER | openssl base64 -A`.

1. On each native platform run the following with an empty output folder. The tool builds a private clone, stages native modules and the web client, runs a smoke test, and writes an archive and a build receipt.

   ```sh
   node z3/server/build.mjs "$VERSION" "$OUTPUT" "$COMMIT"
   ```

2. Collect the three archives and their matching receipts in one folder from trusted builders. Check the source commit and the builders before signing. On the signing machine use a trusted copy of the release tools. Only this step takes the private key.

   ```sh
   node z3/server/sign.mjs "$VERSION" "$OUTPUT" --keychain
   ```

   For a PEM signer replace `--keychain` with `"$KEY"`. The signer checks all three builds and signs one manifest containing the product, versions, commit, platform hashes, sizes and extracted tree hashes. Distribute its printed installer command through an independently trusted channel. Anyone who can replace a GitHub download could replace a checksum next to it. Existing servers use their built-in key, verify downloads before extraction, verify cached files before preflight and refuse downgrades. A compromised release account could hide updates or replay a previously signed release. A compromised signing key requires a new trusted distribution of the public key.

3. Copy the signed folder to the Mac builder. Keep it separate from the Mac output. Follow the [Mac release guide](desktop-release.md) with the same commit and version.

   ```sh
   APPLE_KEYCHAIN_PROFILE=z3-notary node z3/desktop/installer/build.mjs --signed \
     --ref "$COMMIT" --version "$VERSION" --servers "$OUTPUT"
   ```

   The app embeds the verified SSH installer. The publisher checks the files again and includes just the server archives, installer and signed manifest alongside the app. Do not publish a Mac-only latest release once server updates are enabled. Keep older releases available for verified repairs. To undo a bad release, publish a newer one.

## Prove it before publishing

Run `node --test z3/server/release.test.mjs` and the server self-update and launcher tests. On disposable accounts, fail service registration, retry the same signed installer, check that a completed installation refuses a second install, pair an owner and a member, start work, cancel a waiting update and then let one finish. Keep a background agent running past the five-minute CLI session lifetime and confirm the update still waits. Test offline repair against a stopped service. Test one valid upgrade and one candidate that passes preflight but fails during startup. Confirm the real server version, CLI target, environment identity and both sets of SQLite tables after each trial. Use a VM with a user service manager for login, logout, SSH and reboot checks. A container without systemd can test the archive and launcher directly.
