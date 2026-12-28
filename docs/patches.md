# The patch stack

Each patch is one commit named `foxnet: <name>` on top of an upstream release tag,
in this order. (foxnet is the private network these builds run on.) The switches,
kinds and focused tests for the ones the server and desktop builds use are in
`PATCHES` at the top of [`scripts/t3-mcp-build.py`](../scripts/t3-mcp-build.py).

| patch | kind | what it does |
|---|---|---|
| `external-mcp` | server | An outside client can act as a thread, with the MCP tools and modes a provider gets there, through an `X-T3-Thread-Id` header |
| `thread-messages` | server | `thread_post_message` MCP tool: an outside agent posts assistant messages into its own thread |
| `snooze-random` | server | "Random" in every snooze menu, and a `thread.snoozeRandom` shortcut (⌘G). Wakes the thread at a random minute between the soonest and latest timed options, preferring 08:00–20:00. Stored as its own setting, `snoozeRandomOption`, so stock clients still decode the settings |
| `thread-avatars` | server | An avatar per thread: emoji, Lucide icon, monogram, or an image. Kept as an `avatar:*` thread tag, so it syncs; images are stored by the server. Agents can set one with `t3_thread_organize` |
| `bots` | server | Threads marked as bots get their own section, never auto-settle, and show a status summary. Also Tide, the small strip that shows which threads are running, asking or need attention. Kept as a `bot` thread tag |
| `multiplayer` | server | Several people share one environment on a Linux machine. Each works as their own Linux account, with their own agents, sign-ins and links, and opens each other's conversations. Off until someone sets sharing up. The branch's `docs/user/share-with-people.md` describes it |
| `invitation-links` | web | Invitations use a link host that opens Z3 when tapped on an iPhone, and the invitation page offers **Open in Z3** beside joining in the browser. Off without the two hosts in `.env` ("Invitation link hosts") |
| `reup-button` | desktop | The sidebar's update button runs a scheduled task named "foxnet reup", which asks an agent to do the update, instead of T3's updater |
| `quiet-update` | desktop | That button keeps its idle look while an update waits |
| `mobile-bots` | mobile | Bots, Tide and thread avatars in the iOS app. A pull from the right edge opens Attention, up picks Bots and down Home; the distances are constants in `edge/edgeGeometry.ts` |
| `mobile-build` | mobile | Builds the iOS app as Z3: name, icon, `z3` URL scheme, Personal Team signing |
| `mobile-header` | mobile | "z3" title, and the filter chips become two header menus |
| `mobile-swipe-snooze` | mobile | Swipe a thread right for its first snooze option |
| `mobile-multiplayer` | mobile | Joining a shared environment from an invitation, who takes part in a thread, My threads / All threads, and requests that only their own person can answer. Setting up sharing stays on web and desktop |

Kinds: **server** patches go into the server and every client we build;
**web** ones into the web client and the desktop app; **desktop** ones only into
the desktop app; **mobile** ones only into the iOS app,
which is built from the whole branch. Server patches come first because client
builds start from the server-patched tree.

`scripts/t3-mcp-build.py stack V` shows which branch a build of V would use. It
writes the commits out as patch files in `~/.t3/z3/patches/<commit>/`; those are
generated, so never edit them.

## The desktop app: Z3 beside vanilla

The desktop build is a separate app, Z3, so stock T3 Code can stay installed and
keep updating itself. It isn't a patch: `desktop/` changes a finished copy of the
release's app, in this order.

1. Replace `apps/server/dist` in `app.asar` with our server and desktop client.
2. Put `boot.cjs` in `app.asar` as the entry point. It gives the app its own T3 home
   (`~/.t3/z3-app`), Electron profile (`Application Support/z3`), `z3://` links and
   name, then runs T3's main process unchanged. The menus, message boxes and sidebar
   wordmark are renamed there too.
3. `identity.mjs <stock .app> <Z3.app> <icons>`: bundle name and id, helpers, link
   scheme, icon (`icon.sh` compiles it) and updater cache.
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

On a port, check what `boot.cjs` hooks: the `desktop:get-app-branding` channel and
the wordmark's `a svg[aria-label="T3"]`. If either moved, that spot says T3 Code
again and nothing else breaks. `identity.mjs` stops if the helpers changed.

## Invitation link hosts

`Z3_JOIN_HOST` and `Z3_SHARED_HOST` in `.env` are the bare hostnames behind tappable
invitations. The iOS scripts export them to `app.config.ts`; the web and desktop builds get
them as `VITE_Z3_JOIN_HOST` and `VITE_Z3_SHARED_HOST`. They are in the client builds' cache
key and in the iOS fingerprint, so changing one rebuilds the clients, and the iOS app
natively. The server build doesn't depend on them.

## A shared server on Linux

`scripts/t3-mcp-build.py linux-prepare V` makes the build that several people can share
(arm64 only): the validated server bundle, upstream's Linux native modules and Node's
Linux release, both checked against their published checksums, and a web client built
from the patched source. The published client has no People settings and can't open an
invitation. It prints a self-contained folder in `~/.t3/foxnet-linux/`; its `manifest.json`
has the commit of the patch stack, the archives' checksums and one for the whole tree.

Copy the folder to a place on the Linux machine that is owned by root, and run the smoke
test there, as an ordinary account:
`python3 t3-mcp-smoke.py <dir>/node/bin/node <dir>/runtime <server patches, comma-separated>`.
Then run `<dir>/bin/t3 serve` as its own account; the branch's
`docs/user/share-with-people.md` says how to prepare the machine. `serve` prints a pairing
code at each start, so keep its output out of the system journal.

## Porting to a new release

1. `scripts/port.sh V` makes `nightly/<build>` from upstream's tag in the `t3code/`
   worktree and cherry-picks `current` onto it. It stops at a conflict. Resolve
   it, `git add`, and continue with
   `git -c core.hooksPath=/dev/null cherry-pick --continue`. (Upstream's commit
   hook runs knip, which fails on exports only our later patches use.)
2. Fix what merged but no longer fits: `git commit --fixup <commit>`, then
   `GIT_SEQUENCE_EDITOR=true git -c core.hooksPath=/dev/null rebase -i
   --autosquash v<V>`.
3. Typecheck before any build is installed. With the Node version from the tree's
   `engines` on PATH: `corepack pnpm install --frozen-lockfile`, then
   `node_modules/.bin/effect-tsgo tsc -p apps/<web|mobile>/tsconfig.json --noEmit`.
   Compare with the known errors below. A port that shipped with three extra web
   errors crashed the app on load.
4. `node_modules/.bin/vp fmt --write` on the files we touch.
5. Build: `python3 scripts/t3-mcp-build.py prepare V`, then `desktop-prepare V`.
   Set `T3_MCP_TESTS=1` only when a patch's code changed: it runs the focused tests
   in `PATCHES`.
6. Push `nightly/<build>`. Once it's in service, tag it `deployed/<date>-<build>`,
   move `current` to it, and push both.

A port is either a *fit* (moved context, imports, a renamed helper) or a change to
what the patch does. Say which in the port's notes.

**Known type errors** (`.6885`): web has five in `threadAvatars.ts` and
`ThreadAvatarDialog.tsx`, plus upstream's own in
`packages/client-runtime/src/connection/routes.ts` and `t3ToolSummary.ts`; mobile
has only the last two. The server has nine: three in `ws.ts` and one each in
`AssetAccess.test.ts`, `binCli.ts` and `WorkflowStore.ts`, and three in
`packages/source-control-tanstack-source`.
Picking a project image as an avatar is broken: `ws.ts` uses an undefined
`workspacePaths`.

## Porting multiplayer

The patch keeps people apart by wrapping what upstream already has, so new upstream
code can get around it without a conflict or a type error. On every port, read
upstream's diff for:

- **New RPCs and HTTP routes.** One that names a thread or lists several needs the
  owner's rules: `RpcAuthorization.onlyOwnThreads`, or `MultiplayerStore.managedBy`
  for a list. Give it a row in `RpcInstrumentation.ts` too.
- **New MCP tools.** One that changes the environment is for its owner
  (`McpToolAccess.writesEnvironment`).
- **New orchestration commands.** `SharedThreads.isSharedCommand` lists what anyone
  may send to someone else's thread; everything else is refused.
- **Child processes, terminals and temporary files.** They must go through the Effect
  services `ExecutionIdentity.ts` wraps. A direct `node:child_process` call runs as
  the server.
- **Shared installs and caches.** What a person's agent could write must not be run by
  others, and an answer that depends on a login needs `executionCacheKey`.
- **Peer links.** An address an agent supplies goes through `encryptedPeerOrigin`.

Then run the lab in the branch's `scripts/multiplayer/README.md`, on a disposable
Linux machine. It is the only check of the isolation itself.

`agentContextBudget.json` conflicts whenever upstream edits a tool. Take either side,
run `src/provider/AgentContextBudget.test.ts`, and put in the number it measured.

`.6885` was a fit, plus three places where new upstream code needed the same rules:
the guest-link list shows a person only their own threads, a failing agent isn't
reinstalled as a person's account, and an address an agent supplies still can't be
plain http on a LAN.

## Changing a patch between ports

Branch from `current`, make the change, and fold it into that patch's commit as in
step 2. Then move `nightly/<build>` and `current` to the result, build and install.
That needs a force push, so check that the old tip has a `deployed/` tag first.

## Conflict patterns

- **An upstream component was restructured:** take upstream's side of every
  conflict and add the feature back. That has been quicker than merging hunk by
  hunk.
- **Upstream moved code to another file:** apply our change where the code went.
- **React Compiler churn:** upstream keeps removing `useCallback`, `useMemo` and
  dependency arrays, which breaks picks that touch them.
- **A pick applies but the build fails:** the first `PARSE_ERROR` in the build log
  names a clash with upstream's own new code, such as the same import added twice.
- **`.6820`:** upstream removed the `@t3tools/contracts` barrel, so imports name a
  module, and a contracts module we add needs its own line in
  `packages/contracts/package.json` `exports`.
- **`.6885`:** its database migrations stop an older build from starting on the same
  database, so back it up before the server is upgraded. Going back means restoring
  that copy.

## iOS

`scripts/z3-mobile-prepare.sh V`, then `scripts/z3-mobile-build.sh` (settings in
`.env`). A JS-only build takes about 6 minutes; a new release changes the native
fingerprint, and that takes 40–50. "The Xcode build system has crashed" has gone
away on a plain rerun each time. Exit 69 means the phone wasn't visible: install
later with `--install-only`, or publish with `--install-only --ota`.
