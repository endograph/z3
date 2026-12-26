# z3 — agent entry point

Our customized [T3 Code](https://github.com/pingdotgg/t3code): a stack of patches
on upstream's nightlies, and the tools that port and build it.

**This repo is public.** Nothing personal goes into a commit on any branch:
no credentials, device or team ids, hostnames or addresses, account details, or
notes about whose machine does what. Values go in `.env`, private notes in
`CLAUDE.local.md` or `private/`; all are gitignored. If `CLAUDE.local.md` exists,
read it: it says where this gets deployed and the rules for that.

## Two kinds of branch

| | what | where it's checked out |
|---|---|---|
| `main` | tools and docs. Ordinary history | the repo root |
| `current` | the T3 source in service: an upstream release tag plus one `foxnet: <name>` commit per patch | `t3code/`, a worktree `main` ignores |
| `nightly/<build>` | the stack ported to that release, e.g. `nightly/6820` | made by `scripts/port.sh` |
| tag `deployed/<date>-<build>` | a stack that went live; the way back | |

`main` shares no history with the others, so never merge between them. The source
branches are rebased onto upstream, never merged with it.

`docs/patches.md` says what each patch does and how to port or change one.

## Rules

- One commit per patch; the builder refuses anything else.
- Typecheck a port before building it.
- `scripts/t3-mcp-smoke.py` is part of the server build's cache key: editing it
  forces a rebuild.
- `upstream` can't be pushed to from this clone. Pull requests to T3 Code go
  through a separate fork.
- After changing the scripts: `python3 -m unittest discover -s scripts/tests`.
