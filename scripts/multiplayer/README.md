# Multiplayer lab

Runs a [commons](../../docs/user/share-with-people.md) on one Linux machine and checks it with real clients. Everything runs as the account that starts it. Each script deletes and rewrites its own folder in `/tmp`, and nothing else.

## Machine

- Node and `git`, with this repository installed (`pnpm install`) in a folder the account can read.
- For the scripts that link two environments, `sudo -n ip` for that account.

## Commands

Run them from the repository root. Each starts its own server on loopback with a new database. On a busy machine set `LAB_PATIENCE=5` to multiply the timeouts.

```sh
# Every scenario over HTTP and WebSocket, and threads that follow each other in a personal
# environment; exits 1 if a check fails.
node scripts/multiplayer/acceptance.ts

# Two people with their own Codex and Claude sign-ins: everything that could reach an account,
# someone who is signed out, and what Stop and removal end.
node scripts/multiplayer/providers.ts

# The launcher: without one, with the guide's example, and with ones that cannot run.
node scripts/multiplayer/launcher.ts

# A personal environment, a commons and the one-way link between them.
node scripts/multiplayer/links.ts

# Someone's own MCP server in their threads there: Claude and Codex, subagents, a schedule and
# another agent's message, what others get, and how each way of taking it back ends a call.
node scripts/multiplayer/personal-tools.ts

# An outside app that may read or comment: its sign-in, what each agent reads of its comments and
# when, what they never start, the limits, and what disconnecting it ends.
node scripts/multiplayer/comments.ts

# Threads that follow threads here and across the link: the warning, automatic turns, loops, the
# budget, a machine that is away, a restart and the end of the link. With another checkout,
# its server also opens the database, as after going one build back. Takes about five minutes.
node scripts/multiplayer/follows.ts --previous ../previous-build

# Two browsers through the built web app, with a screenshot of each step.
(cd apps/web && T3CODE_WEB_SOURCEMAP=0 pnpm exec vp build)
pnpm exec playwright install chromium
node scripts/multiplayer/screens.ts --out ./screens

# Adding a commons to a personal app, with the link refused and retried, then
# browsing both environments while the commons is reachable, gone and syncing.
node scripts/multiplayer/link-screens.ts --out ./link-screens

# The owner and a member each signing in and out from Settings, side by side.
node scripts/multiplayer/sign-in-screens.ts --out ./sign-in-screens

# A server to click through yourself: prints one link for each person.
node scripts/multiplayer/demo.ts

# A commons where signing in is the only way in, and a fake service that signs anyone in as any
# email, both over HTTPS on localhost. Also runs on macOS. With --with-links it is an ordinary
# commons, and the fake stands in for Z3's service. --check signs in by itself and exits 1 if a check
# fails.
node scripts/multiplayer/own-sign-in.ts
```

## What a prompt can say

The agent doubles act on these lines of a prompt and ignore the rest:

| Line                 | What it does                                                     |
| -------------------- | ---------------------------------------------------------------- |
| `SAY <text>`         | Answers with the text                                            |
| `HOLD <file>`        | Works until the file exists                                      |
| `ASK <question>`     | Asks for approval                                                |
| `QUESTION <text>`    | Asks a question with two answers; Claude only                    |
| `RUN <command>`      | Runs a shell command and answers with its output                 |
| `DELEGATE <prompt>`  | Starts a delegated task through T3 Code's tools; Claude only     |
| `TOOL <name> <json>` | Calls a T3 Code tool, or another server's with `<server>:<tool>` |
| `CONTEXT`            | Answers with what this session remembers; Claude only            |

A double is signed in as the name in the file `login` of its account folder, which `claude whoami` and `codex whoami` print. The lab signs people in there, and plants a login in the default folders and the server's environment that nobody's work may use.

## What is mocked

| Mocked              | How                                                                    |
| ------------------- | ---------------------------------------------------------------------- |
| Codex and Claude    | `doubles/codex.mjs` and `doubles/claude.mjs`, behind the real adapters |
| `gh` and its login  | `doubles/gh.mjs`, whose token names its account                        |
| api.github.com      | `doubles/github.mjs`, loaded into the server; other hosts are refused  |
| A hosted MCP server | One in `personal-tools.ts`, reached without its TLS and address check  |
| `ssh` to github.com | `doubles/ssh.mjs`, which serves a bare repository in the lab's folder  |

The link and sign-in scripts give the machine's loopback interface one more address, in Tailscale's range, because T3 Code links to nothing else without HTTPS. It is gone after a restart.

The server, its database, the account's home, processes, terminals, Git and sockets are real. Nothing here shows that a real provider, GitHub, push notifications or a native client work.

## Direct Bobbot in a running commons

Bobbot connects on demand as an ordinary member. Only use a trusted loopback server or a private SSH forward to a commons you have permission to test. Everyone there can access the same files and programs.

1. As the owner, add a person named **Bobbot** with a one-time link and no other factors. Keep the link private.
2. Check the local port and environment ID against the intended server. Run `node scripts/multiplayer/bobbot.ts accept PORT ENVIRONMENT_ID` with just the invitation token on standard input from a private file or password manager. Never put the token in the command line. This accepts a standard device pairing token, not an email or key invitation.
3. Run `node scripts/multiplayer/bobbot.ts list` to see projects, threads and which threads are Bobbot's. Each command reconnects with the same session and exits. The saved environment ID guards against pointing the tunnel at a different commons.

Use these arguments after `node scripts/multiplayer/bobbot.ts`.

| Arguments                                                              | Result                                                                                                                                          |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `create PROJECT_ID "Title"`                                            | Start an empty thread and return its link.                                                                                                      |
| `share THREAD_ID`                                                      | Return a link to Bobbot's thread for people in this commons. Everyone there can already read it. The link uses this machine's loopback address. |
| `watch THREAD_ID` or `unwatch THREAD_ID`                               | Change Bobbot's watch list.                                                                                                                     |
| `join THREAD_ID`                                                       | Work alongside a member in a thread of Bobbot's own.                                                                                            |
| `follow OWN_THREAD_ID SOURCE_ID` or `unfollow OWN_THREAD_ID SOURCE_ID` | Change a follow without enabling automatic work.                                                                                                |
| `send-with-agent OWN_THREAD_ID "Prompt"`                               | Start a turn using Bobbot's own configured provider. This can spend model usage.                                                                |

To remove Bobbot, choose **Remove** in People, then run `node scripts/multiplayer/bobbot.ts forget` to delete the local session. Forgetting alone leaves server access intact. Removing a member preserves their history. The session lives in `~/.local/share/z3-bobbot/session.json` and the client refuses to overwrite it.
