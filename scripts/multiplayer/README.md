# Multiplayer lab

Runs a [shared environment](../../docs/user/share-with-people.md) on one Linux machine and checks it with real clients. Everything runs as the account that starts it. Each script deletes and rewrites its own folder in `/tmp`, and nothing else.

## Machine

- Node and `git`, with this repository installed (`pnpm install`) in a folder the account can read.
- An account for the lab whose home is set up like the one in the guide: owned by root, with only the `.ssh/config` from there.
- For the scripts that link two environments, `sudo -n ip` for that account.
- For `logins.ts`, `tmux`, `screen`, `gnupg` and an installed `sshd`, which need not run.

## Commands

Run them from the repository root. Each starts its own server on loopback with a new database. On a busy machine set `LAB_PATIENCE=5` to multiply the timeouts.

```sh
# Every scenario over HTTP and WebSocket, and threads that follow each other in a personal
# environment; exits 1 if a check fails.
node scripts/multiplayer/acceptance.ts

# Whose logins Codex, Claude and ACP agents use, and what Stop and removal end.
node scripts/multiplayer/providers.ts

# Two people with logins and one without at the same time, with the real ssh, tmux, screen,
# gpg and Git, in one worktree too, and removing one of them.
node scripts/multiplayer/logins.ts

# A personal environment, a shared one and the one-way link between them.
node scripts/multiplayer/links.ts

# Two browsers through the built web app, with a screenshot of each step.
(cd apps/web && T3CODE_WEB_SOURCEMAP=0 pnpm exec vp build)
pnpm exec playwright install chromium
node scripts/multiplayer/screens.ts --out ./screens

# Joining from inside a personal app, with the link refused, retried and declined, then
# browsing both environments while the shared one is reachable, gone and syncing.
node scripts/multiplayer/link-screens.ts --out ./link-screens

# Sharing a new machine and inviting someone from a thread, with the agent's side scripted.
node scripts/multiplayer/ask-screens.ts --out ./ask-screens

# Two people signing in and out of Claude and Codex from Settings.
node scripts/multiplayer/sign-in-screens.ts --out ./sign-in-screens

# A server to click through yourself: prints one link for each person.
node scripts/multiplayer/demo.ts
```

## What is mocked

| Mocked              | How                                                                    |
| ------------------- | ---------------------------------------------------------------------- |
| The agent           | `doubles/agent.mjs`, an ACP agent that follows its prompt line by line |
| Codex and Claude    | `doubles/codex.mjs` and `doubles/claude.mjs`, behind the real adapters |
| `gh` and its login  | `doubles/gh.mjs`, whose token names the person                         |
| api.github.com      | `doubles/github.mjs`, loaded into the server; other hosts are refused  |
| `ssh` to github.com | `doubles/ssh.mjs`, which serves a bare repository in the lab's folder  |

The link, ask and sign-in scripts give the machine's loopback interface one more address, in Tailscale's range, because a machine an agent names is reached over nothing else without HTTPS. It is gone after a restart.

The server, its database, everyone's folders, processes, terminals, Git and sockets are real. Nothing here shows that a real provider, GitHub, push notifications or a native client work.
