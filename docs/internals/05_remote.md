# Remote environments

Verify environment identity before sending credentials. Routes and repository matches are hints.
Never downgrade HTTPS or fall back to loopback. Changing the route set revokes PR routing trust.
Reordering preserves it. Keep [identity repair state](../../apps/server/src/environment/ServerEnvironment.ts)
across competing initializers.

## Peer links

- [Peer calls](../../apps/server/src/peer/PeerLinks.ts) intersect `T3-Mode-Limit` with the target's grant.
  Namespace retry keys by caller because callers share one target session.
- Below Full access, preserve [linkOrigin](../../apps/server/src/mcp/linkOrigin.ts) through forks,
  children and spawns. Only same-origin threads may be changed. No project, settings, schedule
  or link changes. Skip setup and layout commands. Refuse launches requiring a layout.
  Even Full access needs [layout approval](04_environment-auth.md#non-standard-principals).
- A captain's takeover of a linked thread never moves the thread. It is two records, one on each
  machine, joined by a `claimId`. [One attempt](../../apps/server/src/peer/CaptainClaims.ts): a
  failed takeover is undone once and reported, with no retries or recovery. The thread's user can
  always release it with the captain's machine off or unlinked.
- Keep thread relay read-only. For client pairing, a personal target requires Full access.
  A commons requires a member link with explicit enrollment permission. Enforce both rules
  on the target. Check every delegated scope for new links.

- **A commons receives Git through a full-access member link.** Only the personal environment
  initiates transfers. The first send of each target branch on a link requires approval of the exact
  commit, keyed to the link's `linkedAt` timestamp so unlinking and relinking withdraws prior
  approval. Receiving creates a separate review ref and never grants send approval. Quarantine runs
  the remote fetch without `alternates`, seeded only with shared anchor refs fetched locally, so
  thin-pack delta resolution cannot reach unshared private objects; `alternates` is attached only
  after fetch succeeds to compute merge-base and diffstat, then removed before promotion.
  - **Send never guesses.** The default branch is the one checked out where the calling thread
    works, never the main checkout's when the caller works elsewhere: a send cannot be retracted.
  - **A review leaves out only what this machine already trusts:** HEAD, origin's default branch and
    commits it sent. Commits received before are never a base, or a second receive would hide
    unreviewed work. They only add "since last receive" beside the full review.
  - **The commons chooses names and counts.** Never return a shell command built from them, and
    cap every list with a total beside it.
  - **Review refs are named by commit and never cleaned up.** The commons can rewrite a branch, so a
    ref here may hold the only copy of its old commits. See
    [`bridgeRefs`](../../apps/server/src/peer/gitBridge/bridgeRefs.ts).
  - **The hub hides behind a forge URL.** The checkout there keeps the forge URL and rewrites it with
    `insteadOf`, so agents and the Git menu must be told that `origin` is the hub.

- **Personal tools travel the link backwards, and only as tool calls.** The personal environment holds
  open a stream to a commons it linked, receives calls on it and posts results, so the commons needs no
  address or credential for it. See [members of a commons](./04_environment-auth.md#members-of-a-commons)
  for whose calls it accepts.

## Route traps

- Hosted pairing keeps the secret in the fragment and strips it from history.
- Chromium ignores PAC for loopback. Remote previews need fixed SOCKS5, renderer-issued media
  tickets per connection and no direct fallback. Tunnel loopback only, never link-local.
  Both listeners must verify the local OS user on Linux and macOS. Windows lacks that check.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops only servers it launched.
  Negotiate capabilities across versions. See [updates](07_server-updates.md).
