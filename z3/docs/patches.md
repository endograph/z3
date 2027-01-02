# Z3 builds and upstream updates

## Branches and builds

Develop on `main` or a branch off it. Land each feature or fix as one commit that explains what
must stay true. [Merge upstream releases](#merging-an-upstream-release).

`current` names what is deployed. Only [tagged releases](desktop-release.md#ephemeral-builds-and-tagged-releases)
get a version tag. The old tools history is on `archive/tools-main`.

`z3/scripts/t3-mcp-build.py` builds the server and the web, desktop and Linux clients of release V
from one commit: `$Z3_STACK` if set, else the branch `nightly/<build>` if there is one, else `main`.
Only committed files count. To test a feature branch, set `Z3_STACK=HEAD`.
`t3-mcp-build.py stack V` prints the commit it would use.

The builder takes the runtime dependencies from T3 Code's published V, so the commit has to contain
V's tag and no newer release. A later upstream commit needs the dependency check below. Keep the `upstream` remote and its tags fetched.

A build is cached under a key made from the files that go into it. Changes to the phone apps, docs, tests
and `z3/` rebuild nothing, except the smoke test (server) and `z3/brand` (everything). Changes to
`apps/web` and `packages/client-runtime` rebuild only the clients, so they don't restart a server.
`NOT_BUILT` and `NOT_SERVER` in the builder list what is left out: a folder that a build starts to
read has to come off that list, or its changes won't be built.

## What Z3 changes

`git diff $(git merge-base upstream/main main) main` is everything Z3 changes. `z3/features.json` lists the features, and
`z3/scripts/z3-features.py` ties the two together: for each feature, its commits, the T3 Code files it
changes and what was edited in merges. `z3-features.py <feature>` has the details. Look there before a
merge, and when upstream builds its own version of something.

For an upstream commit between releases, fetch `upstream main` before running the feature check. It uses the
common ancestor with `upstream/main` to recognize upstream commits past the last tag. A build takes
its dependencies from the last tagged release, so the builder refuses it by default. If `git diff
<release tag> <upstream commit> -- pnpm-lock.yaml pnpm-workspace.yaml patches '*package.json'` changes
nothing outside the mobile apps, build with `Z3_CHECKED_UPSTREAM=<full upstream commit>`. Otherwise
wait for the next release and merge that.

Every commit of ours ends with the features it belongs to, usually one:

```
Z3-Feature: workspaces
```

A new feature goes into `z3/features.json` in the same commit. A merge needs the line only if its result
differs from what Git merges by itself, and must name a feature for every file edited in it.

Git's pre-push hook checks this for pushes to `main`. A checkout without installed dependencies has no
hooks, so the builder and the signed Mac build also refuse a commit on `main` that fails. Fix missing labels before landing.

## Building a fork on Z3

Follow Z3's release tags (for example, `v0.1.19-z3.20261230.2049`), never `main`. Tags never
move, but Z3 may rewrite `main` between releases. Fetch the tags and run
`git rebase --onto <new tag> <old tag>` on your fork's branch to replay just your commits.
Once Z3 stops rewriting `main`, you can use `git merge <new tag>` instead.

In your first commit, add `z3-fork.json` at the repository root with these settings.

```json
{ "baseTags": "v*-z3.*", "featuresFile": "fork/features.json", "trailer": "Fork-Feature" }
```

Add `fork/features.json` in the same commit, for example `{"features":{"colors":"Custom colors"}}`,
and end its message with `Fork-Feature: colors`. Leave `z3/features.json` alone. The feature report,
`check` and the pre-push hook now track only your changes relative to the matching tags.

Stay within about one tagged release of Z3. Apps and servers need the same
`ORCHESTRATION_PROTOCOL_VERSION` in `packages/contracts/src/environment.ts`. Z3's release notes
will say when it changes.

Never add numbered database migrations. T3 Code uses those numbers. Create separate tables with
`CREATE TABLE IF NOT EXISTS` as Z3 does. Never share a data folder between two brands.

## Rewriting the stack

For now, fold and rebase right before a tagged release or as part of an upstream update, when no
other work is open. Between those, only add commits. Every open branch has to move after a rewrite,
so tell its owner. Once Z3 is stable and has a few users, the maintainer ends this phase: then merge
upstream releases and never rewrite `main`.

Fetch both remotes, record the exact
`origin/main` tip as `old` and tag it under a fresh `history/<date>-<name>` before replacing it.
Choose the agreed commit on upstream `main` as the base. Integrate any upstream changes separately
first so the rewrite itself can preserve every file.

In an isolated worktree, make a linear branch from that base. Fold fixes and hand edits from
`git show --remerge-diff` into their features. Keep each feature's clients, tests, texts and docs
together. Check each commit and run `z3/scripts/z3-features.py check` at the tip.
Require `git diff --exit-code "$old" HEAD` to show identical files. Publish the backup tag to
`origin`, then replace main with
`git push --force-with-lease=refs/heads/main:"$old" origin HEAD:refs/heads/main`.
If the lease fails, account for the new work before trying again.

## Name and artwork

The build scripts apply `z3/brand/brand.mjs` to their own copy of the source. They use
[`assets/foxnet/z3`](../../assets/foxnet/z3) by default. To build another app, copy that
folder, replace its artwork and edit `brand.json`. Set `export Z3_BRANDING_DIR="/path/to/folder"`
before the usual Mac, server or phone commands. Use the same folder through signing and publishing.

- Choose a name, wordmark, GitHub `owner/repo`, automation email, reverse-DNS app and iOS IDs,
  and a lowercase link scheme such as `acme-desk` without `://`. The scheme names the Mac profile,
  home folders and service, and has at most 40 characters. Keep it and the IDs stable. The notice about T3 Tools is automatic.
- `privacyUrl` is an optional HTTPS address for **Privacy**. Without it the apps open `PRIVACY.md` on
  the `main` branch of the repository.
- Use HTTPS links or `null` for the stores and TestFlight. For a separate TestFlight ID add
  `testFlightBundleId`. Z3 keeps its existing phone build settings. Keep the feature lists unless
  you also provide the services those features require.
- Keep the image names and dimensions. `tile` names the square PNG. The Icon Composer project
  includes its layers. The two SVG marks and favicons have no tile. The phone uses the PNG marks,
  welcome images and splashes. Builds use the mark, welcome and splash images in the branding
  folder. The copies in the apps are for development.
  Run `node z3/brand/config.mjs digest` to validate the folder.

The step writes the distribution record, adjusts static links and replaces the artwork. It also puts
your name wherever texts say T3 Code or Z3, so keep writing "Z3" in new texts. The sign-in service
is not part of a build: set its `SERVICE_NAME`. It keeps
the original wire protocol and version track. Sign-ins return to the app at `<scheme>://attest`. With the
private beta gate, the sign-in service [has to allow that](../../infra/relay/email-attester.md#allow-another-app).
`rename.mjs` preserves T3 service names. `check.mjs` checks the built app for upstream names and icons.
The builder uses this checkout's branding scripts and includes the folder contents in the cache keys.
After changing the folder, run phone preparation again or start a TestFlight archive from a clean tree.

## The desktop app: Z3 beside vanilla

Install the [Mac release](desktop-release.md) alongside T3 Code. Its update button follows
Z3's latest published release on GitHub. Keep upstream's sidebar button when merging. The private
beta sign-in screen uses the same desktop updater before the router or a server connection is ready.

The older build has no feed, so replace it once by hand. Its scripts in `z3/desktop/` make the
following changes to a finished copy of T3 Code.

1. Replace `apps/server/dist` in `app.asar` with our server and desktop client.
2. Put `boot.cjs` in `app.asar` as the entry point. It gives the app its own T3 home
   (`~/.t3/z3-app`), Electron profile (`Application Support/z3`), `z3://` links and
   name, then runs T3's main process unchanged. Menus, message boxes, the permission helper
   and the recovery page are renamed there too, and download links go to Z3's releases.
3. `identity.mjs <stock .app> <Z3.app> <icons>`: bundle name and id, helpers, link
   scheme and icon (`icon.sh` compiles it). It removes the update feed, whose releases are stock.
4. Sign it. An unsigned change hangs at launch.

To use Z3 and T3 Code as clients of one independently running server, set
`"localEnvironmentEnabled": false` in each `desktop-settings.json`.
Neither then starts a server, and both show the same threads. Turning on "Local
environment" in vanilla while that server has the same T3 home makes vanilla refuse
to open ("This T3 home is unavailable") until the setting is put back; the server
isn't affected. In Z3 the same switch starts a second, empty server.

The Mac release keeps the same home, profile and page origin (`t3code://app`) as the older Z3
build. Keep the early name override in `apps/desktop/src/boot.ts` for existing profiles without
`own-keychain-item`. They use the old `t3code` keychain item for saved connections. New profiles
get that marker and use Z3's own item.

After a merge, check what `boot.cjs` hooks: the `desktop:get-app-branding` channel, the `data:` pages
and `prod-resources/icon.png`. If one moved, that spot says T3 Code again and nothing else
breaks. `identity.mjs` stops if the helpers or the feed changed.

## Link hosts for a commons

`Z3_JOIN_HOST` and `Z3_SHARED_HOST` in `z3/.env` are the bare hostnames behind tappable
links into a commons. The iOS scripts export them to `app.config.ts`; the web and desktop builds get
them as `VITE_Z3_JOIN_HOST` and `VITE_Z3_SHARED_HOST`. They are in the client builds' cache
key and in the iOS fingerprint, so changing one rebuilds the clients, and the iOS app
natively. The server build doesn't depend on them.

Pairing and enrollment links are sent as `https://<join host>/join#token=…&shared=1`. The
link host only has to list `/join` in its `apple-app-site-association` file and send
browsers on to the same path on the host of the commons, where the server redirects it to `/pair`.

A commons prints its own links as `/join#token=…&shared=1` too, on its own address, because the
server doesn't know the link host. For a link that opens the iPhone app when tapped, mint it with
`t3 auth pairing create --base-url https://<join host>`.

**Copy link** on a thread or an environment writes a link without a secret. In a commons with an
https address it is that address and the page's path; a tailnet address is used only when the
commons has no other. Everything else, personal machines included, goes through the launcher at
`https://<join host>/open#/threads/<environment>/<thread>` or
`…/open#/environments/<environment>`, so a personal machine's address never gets into a link. The launcher
page opens the same path as `z3://`. For the iPhone app to take these links, the association file of
the join host lists `/open`, and that of the shared host `/threads/*` and `/environments/*`.
Without a join host, threads are linked at `app.t3.codes` and
environments as `z3://`. The formats are in `packages/shared/src/destinationLinks.ts`.

`/pair` never joins a commons by itself. It asks the server, whose public
`/.well-known/t3/environment` says `commons: true`, so links without `shared=1` wait too. Clients
newer than their server still go by `shared=1`. **Open the app** is only offered on iPhone, iPad and
Mac: Z3 has no build for other systems, so add them in `z3App.ts` when it does.

The web page and the phone app share their note and error texts in
`packages/client-runtime/src/memberJoin.ts`. The phone app reads the name of the commons from the same
public address and sends the code only on **Join**.

## The private beta

`T3CODE_BETA_PASS_ISSUER` and `T3CODE_BETA_PASS_PUBLIC_KEYS` in `z3/.env` turn on the sign-in of the
private beta. The server, web and desktop builds and both iOS scripts take them, and they are in the
cache keys of all of these, so changing one rebuilds everything. Set both or neither. Without them an
app has no gate. Servers and browser pages never have one: a server only takes from these values whose
email sign-in it trusts.

The sign-in service and its keys are described in `infra/relay/email-attester.md`.

## A commons on Linux

`z3/scripts/t3-mcp-build.py linux-prepare V` builds a shared server for arm64 Linux.
For x86-64, append `--linux-arch x64`. Both builds combine the validated server bundle
and Z3's web client with upstream's native Linux modules and Node's Linux release.
The builder checks both downloads against their published checksums. That client
includes People settings, which the published client lacks.

The command prints the path to a self-contained folder in `~/.t3/foxnet-linux/`. Its `manifest.json`
has the commit it was built from, the archives' checksums and one for the whole tree.

Copy the folder to a place on the Linux machine that is owned by root, and run the smoke
test there, as an ordinary account:
`python3 t3-mcp-smoke.py <dir>/node/bin/node <dir>/runtime`.
Then run `<dir>/bin/t3 serve --commons --public-url <address>` as an account of its own; see
`docs/user/share-with-people.md`. `serve` prints a pairing
code at each start unless you supply `--owner`. Keep pairing secrets out of the system journal.

## Merging an upstream release

For routine updates, merge a published release. While `main` is still rewritten, finish by
[rewriting the stack](#rewriting-the-stack) onto the new release, with the merged files unchanged.
Work in a worktree of its own, so `main` stays usable. V has no leading v, and `<build>` is its last
number.

1. Fetch the release and merge it into a branch from an up-to-date, committed `main`.

   ```sh
   git fetch upstream main tag vV
   git worktree add --no-track -b nightly/<build> ../z3-nightly-<build> main
   cd ../z3-nightly-<build>
   git merge --no-ff --no-commit vV
   ```

2. Resolve the source conflicts ([patterns](#conflict-patterns)), including manifests and patches.
   With the release's Node and the repo's pnpm, start both generated files from upstream.
   The script updates the lockfile, verifies it with a frozen install, and uses the server's
   budget test to measure and verify the merged tools. Review both files before staging them.

   ```sh
   git restore --source=vV -- pnpm-lock.yaml apps/server/src/provider/agentContextBudget.json
   node z3/scripts/regenerate.mjs
   git diff vV -- pnpm-lock.yaml apps/server/src/provider/agentContextBudget.json
   git add pnpm-lock.yaml apps/server/src/provider/agentContextBudget.json
   ```

   If the budget test changes how it reports measurements, follow its failure message and rerun
   the script. `git merge --abort` starts over.

3. Read what merged without a conflict too. That is where mistakes hide, because Git compares lines
   and not meaning:
   - Upstream renamed, moved or un-exported something Z3's own files use. Typechecking finds most of
     these. A changed option value or default can still pass.
   - A local name now means something else, such as a `now` that became `nowMs`.
   - Both sides added the same import, case or test, or upstream deleted a file that Z3 changed.
   - Upstream built its own version of something Z3 has. Keep one.
   - New upstream code gets around the rules of a commons
     ([checklist](#merging-with-multiplayer)).
4. Never change, reorder or renumber a migration that has already run, on either side. Databases
   remember what ran and don't run it again. Keep upstream's migrations intact and create Z3's
   separate tables with `CREATE TABLE IF NOT EXISTS`.
5. Take upstream's catalogs (`src/i18n/translations`) exactly as they are with
   `git checkout vV -- <folder>` in each app. Run `vp run i18n:generate` in `apps/web`,
   `apps/desktop` and `apps/mobile`, resolve what it reports in `translations-z3`, then run
   `vp run i18n:check`. See [Z3's own texts](../../docs/internals/z3.md#z3s-own-texts).
   Rerun the regeneration script if the review changed dependencies or agent context.
   Stage the resolutions and commit. Put later corrections in commits of their own.
6. Run `python3 z3/scripts/z3-features.py check`. It lists the features whose files the merge
   edited. Add missing `Z3-Feature` lines with `git commit --amend` before pushing.
   Run `node_modules/.bin/effect-tsgo tsc -p <folder>/tsconfig.json --noEmit` for
   `apps/server`, `apps/web`, `apps/desktop`, `apps/mobile`, `apps/mobile-nitro` and
   `packages/client-runtime`. Run the tests of what conflicted and
   `python3 -m unittest discover -s z3/scripts/tests`.
7. Build in that worktree: `z3/scripts/t3-mcp-build.py prepare V`, then `desktop-prepare V`.
   `T3_MCP_TESTS=1` also runs Z3's focused tests. If the brand step stops, upstream changed a text it
   replaces: update `z3/brand`.
8. If `main` moved on meanwhile, merge it into the branch and repeat the checks. Then fast-forward
   `main` with `git merge --ff-only nightly/<build>` and push normally.
   Delete the branch and its worktree: while `nightly/<build>` exists, builds of V
   use it and ignore later commits on `main`.
9. **Back up the database before a server moves to the new release.** Its migrations can stop the
   older build from starting, so going back means restoring that copy.
10. After the rollout, move `current` to the exact deployed commit and note its hash.

To go back to an older build after `main` has moved on, build its commit with `Z3_STACK`. The
`deployed/*` tags name the rollouts until 2026-12-30.

**Historical type errors** (`.6911`, all six checks passed on Z3 based on `.7124`): web has five in `threadAvatars.ts` and
`ThreadAvatarDialog.tsx`, plus upstream's own in
`packages/client-runtime/src/connection/routes.ts`; mobile has only the last one.
The server has four: one in `WorkflowStore.ts` and three in
`packages/source-control-tanstack-source`.

## Merging with multiplayer

Z3 keeps people apart by wrapping what upstream already has, so new upstream
code can get around it without a conflict or a type error. On every merge, read
upstream's diff (`git diff <old release> vV`) for:

- **New RPCs and HTTP routes.** One that names a thread or lists several needs the
  owner's rules: `RpcAuthorization.onlyOwnThreads`, or `MultiplayerStore.managedBy`
  for a list. Give it a row in `RpcInstrumentation.ts` too.
- **New MCP tools.** One that changes the environment is for its owner
  (`McpToolAccess.writesEnvironment`).
- **New orchestration commands.** `SharedThreads.dispatch` lists what anyone may send
  to someone else's thread; everything else is refused.
- **New ways to start an agent or terminal.** `process/agentLaunch.ts` only sees starts
  that go through `AgentScope.wrap`, and tells a thread's agent from a probe by its
  `threadId` or `T3CODE_THREAD_ID`. Add a provider that serves many threads from one
  process to its `NAMES_NO_THREAD`, and to the list in the user guide.
- **New ways to reach a coding agent account.** `multiplayer/PersonalAccounts.ts` builds
  the services that hold accounts once for each person: the provider registry and its
  instances, provider sign-in, usage, delegate launches and the session scanner. A new
  service that spawns a provider's program, reads its folder or keeps its key belongs
  there too, unless it goes through one of these. Add each new member to its typed
  adapter. Use `effect` for effects and `stream` for streams so the person is chosen
  when the work runs. Decide separately which state everyone must see alike.
- **New provider drivers and options.** A driver stays unavailable in a
  commons until `SEPARATE_ACCOUNTS` lists it; [the membership rules](../../docs/internals/z3.md#members-of-a-commons)
  say when it may. A new option of a listed driver has no effect there until it is
  listed. List it unless it names or holds an account. Add variables a CLI signs in
  with to `SIGN_IN_VARIABLES`.

Then run the lab in `scripts/multiplayer/README.md`, on a disposable
Linux machine.

`.6885` was a fit, plus one place where new upstream code needed the same rules:
the guest-link list shows a person only their own threads.

### Environments shared by the first builds

Builds up to `b6f3ce7aeac` ran each person as a Linux account of their own. Nothing carries
over: set the machine up again as in `docs/user/share-with-people.md`, with empty data.

Later builds, up to `bd094dc109a`, gave each person a home in `people/<id>` in the data
folder and kept the account's own home read-only and without logins. Their data opens as it
is. Make the home writable (`sudo chown -R t3code: /home/t3code`) and sign in to Git and
GitHub there, for everyone. Going back to such a build needs the home emptied and read-only
again.

Builds after that, up to `2ad7c3f741b`, had one coding agent sign-in for everyone, in the
account's own home. Those, and the ones in `people/<id>`, are no longer used: each person
signs in once under **Settings → Providers**. Threads continue from what was said in them,
because the provider's own session stays in the old folder. Sign the old accounts out and
delete the folders once nobody needs them. Sign-ins are in `accounts/<id>` in the data
folder. Older builds ignore it, so going back needs nothing but signing in as before.

## Conflict patterns

- **An upstream component was restructured:** take upstream's side of every
  conflict and add the feature back. That has been quicker than merging hunk by
  hunk.
- **Upstream moved code to another file:** apply our change where the code went.
- **React Compiler churn:** upstream keeps removing `useCallback`, `useMemo` and
  dependency arrays, which conflicts wherever Z3 touches them.
- **It merges but the build fails:** the first `PARSE_ERROR` in the build log
  names a clash with upstream's own new code, such as the same import added twice.
- **`.6820`:** upstream removed the `@t3tools/contracts` barrel, so imports name a
  module, and a contracts module we add needs its own line in
  `packages/contracts/package.json` `exports`.
- **`.6885`, `.7157` and `.7171`:** their database migrations stop an older build from starting on the
  same database.

## iOS

`z3/scripts/z3-mobile-prepare.sh V` (the same commit as the server build of V), then `z3/scripts/z3-mobile-build.sh` (settings in
`.env`). A JS-only build takes about 6 minutes; a new release changes the native
fingerprint, and that takes 40–50. "The Xcode build system has crashed" has gone
away on a plain rerun each time. Exit 69 means the phone wasn't visible: install
later with `--install-only`, or publish with `--install-only --ota`.
