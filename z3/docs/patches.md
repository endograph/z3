# Z3 builds and upstream updates

## Branches and builds

Develop on `main` or a branch off it. Land each feature or fix as one commit that explains what
must stay true. Between rewrites, merge upstream releases.

## What Z3 changes

`git diff $(git merge-base upstream/main main) main` is everything Z3 changes. `z3/features.json` lists the features, and
`z3/scripts/z3-features.py` ties the two together: for each feature, its commits, the T3 Code files it
changes and what was edited in merges. `z3-features.py <feature>` has the details. Look there before a
merge, and when upstream builds its own version of something.

Every commit of ours ends with the features it belongs to, usually one:

```
Z3-Feature: workspaces
```

A new feature goes into `z3/features.json` in the same commit. A merge needs the line only if its result
differs from what Git merges by itself, and must name a feature for every file edited in it.

Git’s pre-push hook checks this for pushes to `main`. Fix missing labels before landing.

## Rewriting the stack

Only rewrite on the maintainer's explicit request. Fetch both remotes, record the exact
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

`apps/web/public/z3-mark.svg` is the logo without its tile, and `z3-mark-small.svg` has shorter tails
for text size. The phone's PNGs are renders of them. Tab icons have no tile either: `favicon-*.png` in
`assets/foxnet/z3` are renders of the two SVGs there, and the step puts a version in their address so
that browsers fetch a changed one. Home screen, installed web app and Dock icons keep the dark tile.

## The private beta

`T3CODE_BETA_PASS_ISSUER` and `T3CODE_BETA_PASS_PUBLIC_KEYS` in `z3/.env` turn on the sign-in of the
private beta. The server, web and desktop builds and both iOS scripts take them, and they are in the
cache keys of all of these, so changing one rebuilds everything. Set both or neither. Without them an
app has no gate. Servers and browser pages never have one: a server only takes from these values whose
email sign-in it trusts.

The sign-in service and its keys are described in `infra/relay/email-attester.md`.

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
