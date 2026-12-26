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
| `reup-button` | desktop | The sidebar's update button runs a scheduled task named "foxnet reup", which asks an agent to do the update, instead of T3's updater |
| `quiet-update` | desktop | That button keeps its idle look while an update waits |
| `mobile-bots` | mobile | Bots, Tide and thread avatars in the iOS app |
| `mobile-build` | mobile | Builds the iOS app as Z3: name, icon, `z3` URL scheme, Personal Team signing |
| `mobile-header` | mobile | "z3" title, and the filter chips become two header menus |
| `mobile-swipe-snooze` | mobile | Swipe a thread right for its first snooze option |

Kinds: **server** patches go into the server and every client we build;
**desktop** ones only into the desktop app; **mobile** ones only into the iOS app,
which is built from the whole branch. Server patches come first because client
builds start from the server-patched tree.

`scripts/t3-mcp-build.py stack V` shows which branch a build of V would use. It
writes the commits out as patch files in `~/.t3/z3/patches/<commit>/`; those are
generated, so never edit them.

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
5. Build with tests: `T3_MCP_TESTS=1 python3 scripts/t3-mcp-build.py prepare V`,
   then `desktop-prepare V`.
6. Push `nightly/<build>`. Once it's in service, tag it `deployed/<date>-<build>`,
   move `current` to it, and push both.

A port is either a *fit* (moved context, imports, a renamed helper) or a change to
what the patch does. Say which in the port's notes.

**Known type errors** (`.6820`): web has five in `threadAvatars.ts` and
`ThreadAvatarDialog.tsx`, plus upstream's own in
`packages/shared/src/wrappedReport.ts` and
`packages/client-runtime/src/connection/routes.ts`; mobile has only the last.
Picking a project image as an avatar is broken: `ws.ts` uses an undefined
`workspacePaths`.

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

## iOS

`scripts/z3-mobile-prepare.sh V`, then `scripts/z3-mobile-build.sh` (settings in
`.env`). A JS-only build takes about 6 minutes; a new release changes the native
fingerprint, and that takes 40–50. "The Xcode build system has crashed" has gone
away on a plain rerun each time. Exit 69 means the phone wasn't visible: install
later with `--install-only`, or publish with `--install-only --ota`.
