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
| `ssh` to github.com | `doubles/ssh.mjs`, which serves a bare repository in the lab's folder  |

The link and sign-in scripts give the machine's loopback interface one more address, in Tailscale's range, because T3 Code links to nothing else without HTTPS. It is gone after a restart.

The server, its database, the account's home, processes, terminals, Git and sockets are real. Nothing here shows that a real provider, GitHub, push notifications or a native client work.
