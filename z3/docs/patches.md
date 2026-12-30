# Z3 builds and upstream updates

## Branches and builds

Develop on `main`. Each feature or fix lands as one commit that says what must stay true, and `main` is never
rewritten. The history before 2026-12-29 was folded into one commit per feature; the detailed one is at the tag
`history/2026-12-29-before-cleanup`. To replay Z3 onto a refactored upstream, start from
`git diff <upstream release> main` and those commits, not from the old history. T3 Code's releases are merged into it
([Merging an upstream release](#merging-an-upstream-release)). `current` and the immutable
`deployed/*` tags name what is deployed. The old tools history is on `archive/tools-main`.

`z3/scripts/t3-mcp-build.py` builds the server and the web, desktop and Linux clients of release V
from one commit: `$Z3_STACK` if set, else the branch `nightly/<build>` if there is one, else `main`.
Only committed files count. To test a feature branch, set `Z3_STACK=HEAD`.
`t3-mcp-build.py stack V` prints the commit it would use.

The builder takes the runtime dependencies from T3 Code's published V, so the commit has to contain
exactly that release. It reads this from the history, where a merge and a rebase look alike:
V's tag must be an ancestor, with no later release and no later commit of upstream's `main`. It refuses
to build anything else. Keep the `upstream` remote and its tags fetched.

A build is cached under a key made from the files that go into it. Changes to the phone apps, docs, tests
and `z3/` rebuild nothing, except the smoke test (server) and `z3/brand` (everything). Changes to
`apps/web` and `packages/client-runtime` rebuild only the clients, so they don't restart a server.
`NOT_BUILT` and `NOT_SERVER` in the builder list what is left out: a folder that a build starts to
read has to come off that list, or its changes won't be built.

What Z3 adds to T3 Code:

| feature                | what it does                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outside agents         | An outside client can act as a thread, with the MCP tools and modes a provider gets there, through an `X-T3-Thread-Id` header                                                                                                                                                                                                                                       |
| Messages from outside  | `thread_post_message` MCP tool: an outside agent posts assistant messages into its own thread                                                                                                                                                                                                                                                                       |
| Random snooze          | "Random" in every snooze menu, and a `thread.snoozeRandom` shortcut (⌘G). Wakes the thread at a random minute between the soonest and latest timed options, preferring 08:00–20:00. Stored as its own setting, `snoozeRandomOption`, so stock clients still decode the settings                                                                                     |
| Thread avatars         | An avatar per thread: emoji, Lucide icon, monogram, or an image. Kept as an `avatar:*` thread tag, so it syncs; images are stored by the server. Agents can set one with `t3_thread_organize`                                                                                                                                                                       |
| Bots and Tide          | Threads marked as bots get their own section, never auto-settle, and show a status summary. Also Tide, the small strip that shows which threads are running, asking or need attention. Kept as a `bot` thread tag. Includes iOS Bots, Tide and thread avatars (pull from right edge opens Attention, up picks Bots, down Home; distances in `edge/edgeGeometry.ts`) |
| iPhone build           | Builds the iOS app as Z3: name, icon, `z3` URL scheme, Personal Team signing                                                                                                                                                                                                                                                                                        |
| Phone header and swipe | "z3" title, header filter menus replacing filter chips, and swipe a thread right for its first snooze option                                                                                                                                                                                                                                                        |
| Reup button            | The sidebar's update button runs a scheduled task named "foxnet reup", which asks an agent to do the update, instead of T3's updater. Only in the desktop app beside vanilla, whose build sets `VITE_Z3_REUP_BUTTON`                                                                                                                                                |
| Commons                | A commons: several people share one environment and its logins, each with their own threads, agents and coding agent accounts, and read each other's threads. Only in an environment first started with `t3 serve --commons`. Also lets any thread follow another, and starts agents through an optional launcher. See `docs/user/share-with-people.md`             |
| Invitation links       | The page a link into a commons opens, which asks where to join. With the two hosts in `z3/.env`, links also open Z3 when tapped on an iPhone ("Link hosts for a commons")                                                                                                                                                                                           |
| Commons on phones      | A link into a commons opens a join screen instead of the pairing form (in both phone apps), joining someone's thread, My threads / All threads, requests that only their own person can answer, the People screen, and signing in to your own coding agents                                                                                                         |
| Personal MCP servers   | A hosted MCP server someone adds to a project on their own server also works in all their own threads for that project in a commons they linked. Their server keeps the sign-in and makes each call. See "Your own MCP servers" in `docs/user/share-with-people.md`                                                                                                 |

## Name and artwork

The repository keeps T3 Code's name, so a merge has nothing to resolve there. `z3/brand/brand.mjs` turns a
build's own copy of the source into Z3: the public Mac app, the server, web and desktop client builds,
and the iPhone builds all run it.

- `config.mjs` has the name, links, artwork, stores and which upstream features each build keeps. The
  step writes them to `packages/shared/src/distribution.ts`, which is `null` in the repository. App code
  asks `hasFeature`, never which build it is.
- `rename.mjs` decides which mentions of T3 Code change. T3 Connect, T3 Chat, T3 accounts, the GitHub app
  and names that other programs compare with stay.
- `brand.mjs` has a short list of what a text rule cannot do. If it stops with "expected text not
  found", upstream changed that file: update the list.
- `check.mjs` only reads. Each build runs it on what it made and stops at T3 Code's name or icons, or at a
  name that must not be Z3's. A sentence that should keep T3 Code's name goes in `KEEP_COPY`.

The step's files are in the build keys, so changing one rebuilds the server and the clients. An iPhone
tree gets the change as a generated commit on a detached HEAD; `z3-mobile-prepare.sh` starts again from
the source branch. A TestFlight archive is a checkout of `main` that `z3-testflight.sh` gives the same
commit. The builder runs the step of the checkout it is started from, not of the commit it builds.

`apps/web/public/z3-mark.svg` is the logo without its tile, and `z3-mark-small.svg` has shorter tails
for text size. The phone's PNGs are renders of them. Tab icons have no tile either: `favicon-*.png` in
`assets/foxnet/z3` are renders of the two SVGs there, and the step puts a version in their address so
that browsers fetch a changed one. Home screen, installed web app and Dock icons keep the dark tile.

## The desktop app: Z3 beside vanilla

The desktop build is a separate app, Z3, so stock T3 Code can stay installed and
keep updating itself. `z3/desktop/` changes a finished copy of the
release's app, in this order.

1. Replace `apps/server/dist` in `app.asar` with our server and desktop client.
2. Put `boot.cjs` in `app.asar` as the entry point. It gives the app its own T3 home
   (`~/.t3/z3-app`), Electron profile (`Application Support/z3`), `z3://` links and
   name, then runs T3's main process unchanged. Menus, message boxes, the permission helper
   and the recovery page are renamed there too, and download links go to Z3's releases.
3. `identity.mjs <stock .app> <Z3.app> <icons>`: bundle name and id, helpers, link
   scheme and icon (`icon.sh` compiles it). It removes the update feed, whose releases are stock.
4. Sign it. An unsigned change hangs at launch.

Both apps are meant to be clients of one T3 server that something else keeps
running, with `"localEnvironmentEnabled": false` in each `desktop-settings.json`.
Neither then starts a server, and both show the same threads. Turning on "Local
environment" in vanilla while that server has the same T3 home makes vanilla refuse
to open ("This T3 home is unavailable") until the setting is put back; the server
isn't affected. In Z3 the same switch starts a second, empty server.

Left alone on purpose: the page origin (`t3code://app`), which servers and sign-in
trust, and `package.json`'s `name`, which names the keychain item that encrypts
saved connections. A profile copied from vanilla therefore keeps its connections.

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

`/pair` never joins a commons by itself. It asks the server, whose public
`/.well-known/t3/environment` says `commons: true`, so links without `shared=1` wait too. Clients
newer than their server still go by `shared=1`. **Open the app** is only offered on iPhone, iPad and
Mac: Z3 has no build for other systems, so add them in `z3App.ts` when it does.

The web page and both phone apps share their note and error texts in
`packages/client-runtime/src/memberJoin.ts`. The phone apps read the name of the commons from the same
public address and send the code only on **Join**.

## The private beta

`T3CODE_BETA_PASS_ISSUER` and `T3CODE_BETA_PASS_PUBLIC_KEYS` in `z3/.env` turn on the sign-in of the
private beta. The server, web and desktop builds and both iOS scripts take them, and they are in the
cache keys of all of these, so changing one rebuilds everything. Set both or neither. Without them a
build has no gate. An app with them still works with servers that have none.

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
Then run `<dir>/bin/t3 serve --commons` as an account of its own; see
`docs/user/share-with-people.md`. `serve` prints a pairing
code at each start unless you supply `--owner`. Keep pairing secrets out of the system journal.

## Merging an upstream release

Merge a published release, not upstream's `main`: the builder refuses commits between two releases.
Work in a worktree of its own, so `main` stays usable. V has no leading v, and `<build>` is its last
number.

1. Fetch the release and merge it into a branch from an up-to-date, committed `main`.

   ```sh
   git fetch upstream main tag vV
   git worktree add --no-track -b nightly/<build> ../z3-nightly-<build> main
   cd ../z3-nightly-<build>
   git merge --no-ff vV
   ```

2. Resolve the conflicts ([patterns](#conflict-patterns)) and commit. `git merge --abort` starts over.
   Put later corrections in commits of their own, where a reviewer can see them.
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
   remember what ran and don't run it again. Take upstream's files as they are, and put what Z3 needs
   in a new migration after them.
5. Regenerate what is generated instead of resolving it by hand:
   - Translations: take upstream's catalogs (`src/i18n/translations`) exactly as they are, with
     `git checkout vV -- <folder>` in each app. Then run `vp run i18n:generate` in `apps/web` and
     `apps/mobile`, resolve what it reports in `translations-z3`, and run `vp run i18n:check`. See
     [Z3's own texts](../../docs/internals/14_i18n.md#z3s-own-texts).
   - `pnpm-lock.yaml` with `pnpm install`, and `agentContextBudget.json` as described below.
6. Check. With the release's Node version, run `corepack pnpm install --frozen-lockfile`, then
   `node_modules/.bin/effect-tsgo tsc -p apps/<server|web|mobile|mobile-nitro>/tsconfig.json --noEmit`
   for each app, and compare with the known errors below. Run the tests of what conflicted and
   `python3 -m unittest discover -s z3/scripts/tests`.
7. Build in that worktree: `z3/scripts/t3-mcp-build.py prepare V`, then `desktop-prepare V`.
   `T3_MCP_TESTS=1` also runs Z3's focused tests. If the brand step stops, upstream changed a text it
   replaces: update `z3/brand`.
8. If `main` moved on meanwhile, merge it into the branch and repeat the checks. Then fast-forward
   `main` with `git merge --ff-only nightly/<build>` and push normally. Nothing is rewritten, so no
   push needs force. Delete the branch and its worktree: while `nightly/<build>` exists, builds of V
   use it and ignore later commits on `main`.
9. **Back up the database before a server moves to the new release.** Its migrations can stop the
   older build from starting, so going back means restoring that copy.
10. After the rollout, tag the exact deployed commit as `deployed/<date>-<build>` and update
    `current`. Use a new tag for each rollout and keep the old ones.

To go back to an older release after `main` has moved on, build its `deployed/*` tag with `Z3_STACK`.

**Known type errors** (`.6911`): web has five in `threadAvatars.ts` and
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
  commons until `SEPARATE_ACCOUNTS` lists it; `docs/internals/04_environment-auth.md`
  says when it may. A new option of a listed driver has no effect there until it is
  listed. List it unless it names or holds an account. Add variables a CLI signs in
  with to `SIGN_IN_VARIABLES`.

Then run the lab in `scripts/multiplayer/README.md`, on a disposable
Linux machine.

`agentContextBudget.json` conflicts whenever upstream edits a tool. Take either side,
run `src/provider/AgentContextBudget.test.ts`, and put in the number it measured.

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
- **`.6885`:** its database migrations stop an older build from starting on the same
  database.

## iOS

`z3/scripts/z3-mobile-prepare.sh V` (the same commit as the server build of V), then `z3/scripts/z3-mobile-build.sh` (settings in
`.env`). A JS-only build takes about 6 minutes; a new release changes the native
fingerprint, and that takes 40–50. "The Xcode build system has crashed" has gone
away on a plain rerun each time. Exit 69 means the phone wasn't visible: install
later with `--install-only`, or publish with `--install-only --ota`.
