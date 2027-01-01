# Environment authentication

[The environment](../../SECURITY.md) owns authorization. Neither a [relay](06_t3-connect.md)
login nor a socket handshake authorizes an RPC. Check each method in
[RpcAuthorization](../../apps/server/src/auth/RpcAuthorization.ts).

## Scoped sessions and delegation

- Exchange can only narrow grants. Ignore retired scopes, reject empty results before consuming
  a link and never expand stored grants on upgrade. Preserve legacy scopes alongside exact permissions.
- Issuing credentials requires `access:write` **and every delegated scope**, including guest reads.
  Revocation and Connect device approval need only `access:write`. Execution scopes already confer
  OS-user authority. Return raw credentials only on creation.
- Device keys group listings across environments but prove nothing about another host.
  Revoke only on confirmed hosts, covering all sessions bound to that key there.
- Invalid DPoP proofs never fall back to bearer. Keep RPC tickets proof-bound. Never put
  long-lived credentials in URLs. Only send upgrade headers on verified direct routes when
  pending connections can be cancelled on network change. Start ticket fallback concurrently
  until [headers have worked at that address](../../packages/client-runtime/src/connection/headerAddressStore.ts).
  A later ticket request must check a plain HTTP address again first. Only the connect that made
  a check may rely on it, [before the check expires](../../packages/client-runtime/src/connection/driver.ts)
  (`ATTEMPT_CHECK_TTL_MS`) and on the same network.
  Plain pairings renew in place. CLI and Connect sessions cannot self-renew.
- Saving or using a secret reference requires `providers:manage` in addition to the method grant.
  Hide the picker without it. Plain typed answers need only the method grant.
- Saving project scripts requires both `settings:write` and
  `orchestration:operate` on every path. Keep gate scripts out of MCP scheduling.

## Non-standard principals

- [Guest shares](../../apps/server/src/guest/GuestShareService.ts) never authorize sessions, RPC,
  sockets or MCP. Require the active share and a hostname still served by Connect.
  Closing, replacing or archiving invalidates every token.
  Check both the thread’s `guestShare` and [additional links](../../apps/server/src/guest/threadLinks.ts)
  when determining whether a guest may be reading.
- [Outside MCP](../../apps/server/src/auth/McpOAuth.ts) uses PKCE and stateless registration.
  Reject this audience outside `/mcp` except dedicated [peer routes](05_remote.md#peer-links)
  for thread relay, pairing, the Git bridge and personal tools.
  Declare [tool access](../../apps/server/src/mcp/McpToolAccess.ts) and enforce thread-only access
  in handlers. Workflows choose their own modes, so mutations and webhook paths require the
  highest mode allowed here. Narrower callers may read runs.
- Local MCP credentials belong to one current provider session. Worktrees share discovery files.
  Never write credentials, arguments or environment settings there.
- [Layout commands](../../apps/server/src/workspace/TaskFolders.ts) require human approval of
  exact text per project via a `terminal:operate` client. Recheck caller, policy, file and approval
  after waiting. Never run cleanup for a refused creation. Below Full access, agents get neither
  layout nor setup scripts. Missing threads and modes above the administrative ceiling fail closed.
- Below Full access keep Git hooks disabled throughout PR creation except for a human-approved
  push. Cover configured and file hooks, including known shim inputs. Recheck the digest immediately
  before push. Ask again on changes and fail on unreadable inputs. Isolate approved launchers outside
  checkouts and verify executability where supported. Approval covers named inputs only.
- [Elicitation](../../apps/server/src/mcp/McpClientInput.ts) can restart a sessionless tool.
  Consume the reply before side effects. Decline or cancellation always stops the push.
  Where the app asks the person, require their recorded one-use answer for that exact request
  and state. Never accept an adapter's substitute. Without elicitation keep hooks off.

- **Peer-link client pairing.** A personal machine requires full access to mint a client pairing.
  A commons requires a member link with explicit enrollment permission, independent of agent access.
  Automatic discovery also requires opt-in on the source. The linked side checks every request. The same route mints a code that links another environment at a chosen access
  level, and the linking side's RPC requires the caller to hold that level's scopes.

### Identity and access

A person can be a guest on one thread in a personal environment and a member of a
commons. Each grant has its own lifetime. Closing the guest link leaves the membership
alone. Removing the member leaves the guest link alone. Neither grant changes the other
environment's policy, tools or credentials.

Guest links prove possession alone. Member enrollment can additionally require a
device key or email. A sign-in service names an account by issuer and subject, for one client
and one attempt of one transport key. Keep that issuer and subject together. Never infer it from a name, Linux account,
device or session subject, or trust an identity reported by another environment.

By default, only the server and the environment owner should see that pair. Use it to
recognize someone returning or being added. Access still comes from a guest link, an
invitation to a thread or a membership.

### People invited to one thread

Someone invited by email gets a real environment session, so that they can use the normal apps.
That is safe only because of what the session does not hold:

- **`thread:watch` stands in place of `orchestration:read`, never beside it.** Reading scopes cover
  every thread here, so a session with one cannot be narrowed afterwards. With neither, each RPC and
  route refuses unless it opts in. The scope is in no client's set and no pairing link can grant it;
  only enrollment with the invited email does. A refusal names the scope that was missing before,
  since naming `thread:watch` would tell older clients to ask for it.
- **Such a socket gets its own handlers.** [invitedRpc.ts](../../apps/server/src/multiplayer/invitedRpc.ts)
  lists the methods it answers and reduces each answer; the ordinary handlers are never reached. A
  new RPC is therefore refused without anyone thinking of it. Opening one means deciding what its
  answer says about other threads, folders, accounts and people, then adding it there.
- **They are neither the owner nor a member.** An unknown session subject counts as the owner, for
  devices paired before there were members. Invited subjects have a prefix of their own, checked
  before that rule. The same person can also be a member; the two sign-ins have separate
  sessions, and an invitation never admits to a commons.
- **HTTP is closed at the point of authentication**, in
  [MemberLinks.ts](../../apps/server/src/multiplayer/MemberLinks.ts), because several routes check
  who is asking and no scope. The page of older history is the only one that opts in.
- **The link is not a credential.** `/pair#token=z3t_…` names the invitation and starts email
  sign-in. It works on each device until the person is removed, so it must never be redeemable as a
  pairing code. It is no link into a commons either and carries no `shared=1`.
- **Their own environment may follow the thread.** That link is read-only, reaches two tools and only
  the messages of threads they were invited to, and ends with the invitation. To the following side
  the thread is written by others, so its owner still accepts it before news may start work.
- **Removing ends what is open.** It revokes sessions and links and closes streams, not only
  future requests. Asset addresses already signed run out by themselves.

### Members of a commons

A [commons](../user/share-with-people.md) is an environment for several people who trust each other, usually on a machine that lives as long as their work. T3 Code runs as one ordinary account, and every login is common except those to coding agents. It prevents mistakes, such as writing in someone else's thread, and contains nobody: any member's agent can read and change all there is. Do not add rules that only look like isolation. An owner who wants something stricter builds it in the [launcher](../../apps/server/src/process/agentLaunch.ts).

- **An environment session selects a local membership.** `member:<id>` names a `MemberId` on this host. Ordinary device, relay and CLI sessions keep the owner's membership, including custom CLI subjects. An MCP client has no person: in a commons it works only through a link that a member asked for, which `MemberLinks` ties to that member and the linking environment before the credential is released, and rechecks on every use. Names and origin IDs tell links apart and grant nothing. Handlers do not check people one by one: `MultiplayerStore.runAsMember` and `runAsThreadOwner` put the person in the fiber as `CurrentPerson`, and commands, permissions and process starts read it there.
- **An outside app in a commons is nobody.** [`MemberLinks`](../../apps/server/src/multiplayer/MemberLinks.ts) lets in apps from a short list, told apart by where they collect their sign-in because an app names itself. Only a browser signed in as the owner approves one. A code will not do, since members can make codes that read, and nor will an access token, whose holder could collect the sign-in itself. Its session stays read-only, `isOfferedTo` names all it may call so a new tool is refused until someone adds it, and [`commonsAppReads.ts`](../../apps/server/src/mcp/commonsAppReads.ts) leaves only messages in what it reads. It has no membership, so it can own no thread and use nobody's coding agent. Whoever asks the app is unknown here: the app's own settings decide who may.
- **A comment is not a message.** If the owner allowed it, an outside app may post with `t3_thread_comment`. That adds one transcript item of the source `comment` and no message, so nothing that reads messages, such as follows, handoffs or answers, can take it for a person's or an agent's words. It starts, steers and queues nothing: whoever's coding agent it is stays the one who drives it, as the agents' terms ask. [`appComments.ts`](../../apps/server/src/multiplayer/appComments.ts) puts waiting comments in front of the next prompt that the person wrote, never one from a schedule, another agent or a follow, quoted as JSON between markers with a random id. Those of an app that was disconnected are never told.
- **Member enrollment ends in ordinary pairing.** Initial admission enforces every configured factor (email, public key, and any one-time secret invitation, consumed only once). Once a grant is active, sessions holding the full device grant may delegate enrollment to a specific personal machine. The commons records that permission on the link independently of agent access. Only those links can issue short-lived device pairings. Derived pairings carry the same `grant_id`, originating key when known, and `member:<id>` subject so revocation follows them (`PeerClientPairingIssuer` stays scoped to `MEMBER_SCOPES` for non-owners, never `owner`). Only the configured owner receives standard client scopes. Legacy members without grants keep their pairing behavior. Keep the member key distinct from the transport key so transport rotation preserves membership.
- **An environment is a commons from its first start and for good.** `t3 serve --commons` (or `--shared`, the flag that running servers were set up with) records it before the server runs, and only where nobody has worked yet and once the address people open is given. Turning sharing on later would hand someone's own threads, files and logins to everyone they add.
- **Every email sign-in goes through one OpenID Connect service**, Z3's or one the owner names. There is no second path for Z3's: only the default address and client ID differ. [`signInService`](../../apps/server/src/multiplayer/signInService.ts) says which service counts, and `signInRecords` keeps apart from that whether it is the only way in. Ask `isClosed()` for what links and keys may do, never whether a service is set. Nobody is moved to Z3's list unasked: where a setting of earlier versions named another service, `must_choose_sign_in` keeps email sign-in off until the owner decides.
- **Where signing in is the only way in, a commons is closed by default.** Its owner sets that at the first start or later with `t3 commons-sign-in`, never with a later start, as it can lock people out or bring back old ways in. The row in `shared_sign_in` stays at Z3's service too, and an older server takes any row for closed. [`CommonsSignIn`](../../apps/server/src/multiplayer/CommonsSignIn.ts) wraps `EnvironmentAuth` and refuses every session and pairing code that [`signInRecords`](../../apps/server/src/multiplayer/signInRecords.ts) does not list, codes before they are spent. A new way in therefore fails until it records what it is. `t3` commands that make a session for themselves record it with [`admitHostSession`](../../apps/server/src/multiplayer/signInRecords.ts). Links and approved outside apps have lists of their own, and guest links use no session, so they are refused separately.
- **A change of the sign-in leaves no way in from before.** That goes for another service and for closing or opening alike. People are matched by email at a new service, where an old one may be someone else's, so the owner sees and confirms the list: nothing in the code can tell. [`changeSignIn`](../../apps/server/src/multiplayer/changeSignIn.ts) does it in one transaction that only runs while no server does, since a server keeps the settings in memory. Each sign-in ignores what only the other uses, so anything left would work again after a change back. A new kind of session, code or link must therefore end there too. Sessions are revoked and not deleted, because whose a thread is can depend on the link it came by. Replaced addresses are kept in `shared_replaced_emails`, or an old `--allow` would invite whoever has one now. A link waits only for someone who can sign in; the linked side gives up any other. The client secret is a file, so its name depends on the service and client: the new one is written before the transaction and the old one removed after it.
- **Finding someone is not letting them in.** [`admit`](../../apps/server/src/multiplayer/grants.ts) is the only way to become a member. A one-time link names the person, else the account, else the email. Then everything their membership requires is checked, at every sign-in and also for a known account, and has to fit that one person. All of it is one transaction, so a refusal spends neither link nor proof. A thread invitation is settled by `admitInvited` instead and never makes a member.
- **The service says who someone is, and the commons who belongs.** An invited email matches once, and only with `email_verified: true`. From then on the person is the account, `iss` and `sub`, whatever its email becomes. At Z3's service that is no stronger than the mailbox, as its `sub` is a hash of the email. `verified_email` follows the account, while `require_email` stays as invited, or the next start with the same `--allow` would invite whoever has the old address by then. What the service answers can hold tokens and is never logged, `error_description` included. A client takes a callback only for the attempt it started, by exact `state` and once; any other is dropped unsent. The return also names the key that started the attempt, and an app must drop one that names any key but its own: all commons share its callback, so a hostile one can hand its people a sign-in that it started at another commons, and would get their code. Environment ids and origins cannot tell, as it may claim any ([`memberEnrollment.ts`](../../packages/client-runtime/src/memberEnrollment.ts)).
- **A sign-in has one fixed end.** `SessionStore` works it out when the session is made, as the earlier of the sign-in's and the membership's, and no renewal moves it. A device that signs in again replaces its own earlier session, found by its key. A link has no end of its own there: `isLinkActive` asks for any current sign-in of its person, and the refusal has the reason `commons_sign_in_required`, so the linked side waits instead of giving the link up. Schedules use `isActive`, which does not ask. Clients stop renewing once `expires_in` reaches `session_expires_in`, and park the connection until the person signs in, since a retry could never succeed.
- **An unfinished sign-in leaves nothing on disk.** Anyone can start one, so its DPoP proof is recorded only once the person is let in, and each attempt brings the service one code, counted in memory. The server signs what an attempt has to remember into `state`, and derives the PKCE verifier and the nonce from it with a key that lives as long as the process. They need different labels, since the ID token shows the nonce. What it remembers includes the return address. `/sign-in` sends the code only there: to an app's own `<scheme>://attest`, which [`isAppSignInCallback`](../../packages/shared/src/signInCallback.ts) keeps apart from web addresses, or to `/pair` at an address of the commons. `state` is spent in the transaction that lets the person in, and requests to the service stay outside of it. That transaction calls `PairingGrantStore` directly, because `createPairingLink` waits for a lock whose holder may be waiting for the database.
- **The server's operator names the addresses people sign in at, never a request.** They come from `--public-url`, which a commons keeps. `T3CODE_PUBLIC_URL` never replaces a kept one, since `service.env` repeats it on every start. The first `https` one is the client ID and where the service sends people back, and a browser may return to `/pair` at any of them. A visitor writes the request's headers, so they decide nothing. A commons from before the option starts without one, with a warning, since an update must not take it down.
- **An address below onz3.app is a shared site.** `t3 serve --public-url auto` gets one from [our own service](../../infra/relay/commons-addresses.md), with a Cloudflare Tunnel and connector of its own beside T3 Connect's. Another commons there is the same site to a browser: `SameSite` does not keep its pages out, and it can set cookies for the common domain. So [`sessionCookieNames`](../../apps/server/src/auth/utils.ts) uses `__Host-` names at these addresses and reads no other. Ask it for the name wherever a session cookie is read or written, and never add another cookie without the prefix. A neighbor's page can also cause reads that carry our cookies and no `Origin`; `isFromNeighbor` refuses those. The tunnel's token is a secret everyone in the commons can read, which is why it can be renewed.
- **A beta pass is the app's own sign-in, never a commons's.** A server never asks for one, as a commons may trust another service than the app that joins it. The apps keep that service's keys pinned, since a pass has to work offline.
- **A start settles what older servers left, before anything else reads it.** [`upgradeSignIn`](../../apps/server/src/multiplayer/upgradeSignIn.ts) runs in one transaction when the store is built, and first in `t3 commons-sign-in`. It keeps out whom "Require a confirmed email" kept out, as nothing else would once that is gone, and forgets accounts at Z3's service that are not `email:<hash>`, so that their email finds them once more. It runs at every start and leaves no note of it, because an older server may run in between.
- **Nothing goes out, except a member's own tool calls.** In a commons `PeerLinks` refuses to create, read or use an outgoing link, whichever client, tool or cached connection asks. Otherwise anyone here could act on another person's computer. It is not a managed policy, because that would also refuse incoming links. The exception is [`PersonalToolsRelay`](../../apps/server/src/personalTools/PersonalToolsRelay.ts): over the stream that a member's own environment opened, it may ask for a call to one MCP server of the matching project. Do not widen it to anything that starts work, reads files or returns a credential.
- **A person's threads in a commons are fully trusted with their own tools.** The boundary is that no credential is left there. Whoever owns the thread decides, by [`personalServersOf`](../../apps/server/src/personalTools/access.ts), and never what started its turn: subagents, schedules and other agents' messages are that person's work too. This leaves one accepted exposure, since the commons's word about its threads proves nothing against someone who controls its OS account: they can use the tools of matched projects until the owner unlinks. Everything that must hold against them is therefore decided by [`PersonalTools`](../../apps/server/src/personalTools/PersonalTools.ts) in the personal environment: which link, project and server, and that no sign-in leaves. A call that is not allowed when it ends gives no result, even if it was allowed when it began.
- **A repository match says which project is relevant, not who may use it.** Any member can change a commons project's remote. A match uses the checkout's own origin, since forks share an upstream.
- **Token refresh for personal servers is not held to public addresses, though their calls are.** The sign-in is the owner's ordinary one, whose issuer can rightly be on their network, and the commons can neither choose it nor see its answer.
- **Settings are the owner's, whatever an agent's access level.** Full access decides what an agent does without asking, not whose environment it is. What is saved there, MCP servers included, then works for everyone.
- **Everyone uses their own coding agent accounts.** Providers sell an account for one person, so sharing one breaks their terms. [`PersonalAccounts`](../../apps/server/src/multiplayer/PersonalAccounts.ts) builds the provider services once for each person, over that person's own account folder and secrets, and `CurrentPerson` picks the copy. Instance IDs stay the ordinary ones, so threads, settings, stored selections and released clients know nothing of it, and there is no person-specific ID to translate or hide. Do not add IDs for people's instances. This covers coding agents only; do not grow it into separate logins for everything.
- **Work for nobody has no account.** A fiber without a person, or with one who is not active, gets a copy that is never signed in. The default folders, such as `~/.claude`, are nobody's either, and sign-in variables are taken out of the server's environment. Wrong or missing attribution therefore fails like a signed-out provider and never borrows an account. The agent steps of workflows are nobody's on purpose: anyone here can edit a workflow, and the engine's fibers would otherwise carry whoever made it reload.
- **A driver is unavailable in a commons until it is on the list in `PersonalAccounts`.** It may join once two copies under one computer account and home provably use separate sign-ins without a common process, cache or fallback. Claude and Codex keep theirs in a folder a variable names. T3 Code keeps Antigravity's profile and Grok Build's key itself. Copilot, Kiro, Muse Code, fx, Pi and OpenCode keep one for the computer account, and ACP agents each do as they like. A token for each person would separate Copilot, Kiro and Muse Code, if nothing could fall back to the common login.
- **A commons brings its own skills, and people's win.** [`CommonsSkills`](../../apps/server/src/multiplayer/CommonsSkills.ts) keeps them in the state directory and each driver passes that folder to its agent, so nothing is written to a home and an update replaces them. Claude and Codex load the folder as a plugin, whose name prefix keeps it from shadowing a skill someone installed. Cursor goes without: its SDK takes extra skills only from its home folders or from extra workspace roots, which would also let its sandbox write there.
- **Signing in needs no permission to manage providers.** It touches only the caller's own account, so those RPCs skip the providers scope for a known person in a commons. Granting the scope instead would also let members install and update providers.
- **`AgentScope.wrap` is where agents and terminals start.** `AgentLaunch` decorates it to name the person and the folders of their `claude` and `codex` sign-ins, and to put the owner's launcher in front, so providers need no knowledge of any of it. It cannot reach a process that a provider starts without `wrap`. One process may also serve several threads. Codex would serve everyone, so `MultiplayerStore.sharedSessionId` gives each person their own. A launcher that cannot run stops the start; running without it would silently drop what the owner relies on.
- **Fail closed.** A session or thread whose person is unknown or removed starts nothing. Guessing would let work run that nobody here answers for.
- **Removal is T3's normal stop.** It ends sessions, links, runs and terminals, but does not hunt for processes that detached themselves. The person's account folder is deleted, and common logins are left alone.
- **Work outlives its request.** Effects, scheduled tasks and wakeups carry no session, so they run for the thread's or task's owner. Whoever can change what runs later can use that owner's coding agent account, so [`ScheduledTaskService`](../../apps/server/src/scheduledTasks/ScheduledTaskService.ts) keeps a scheduled task to its person as strictly as a thread, the environment's owner included. Once that person is removed it runs nothing, and the owner can only delete it.
- **A thread has one person, and only they work in it.** `SharedThreads` refuses every command on someone else's thread except stopping its run, before it reaches the orchestrator. Do not redirect a refused command to the caller's own thread: which thread, model and folder a message ends up in must be what the person saw. Working together is two ordinary threads in one worktree that [follow each other](../../apps/server/src/orchestration-v2/ThreadFollows.ts), which Join creates. Those must stay the kind that only tells, since two agents in one folder would otherwise wake each other all day. Following knows nothing about people, and the orchestrator, scheduler and compaction know nothing about either.
- **A turn that a follow started never starts another.** [`followStartedRuns`](../../apps/server/src/orchestration-v2/followStartedRuns.ts) walks back to what caused a run, and anything it cannot place counts as started by a follow. A linked server says the same of its runs. Without it, two threads that follow each other would run forever. The budget is the second bound, and the only one where an agent writes to a thread on another machine.
- **Followed text has no authority.** Everything in it is written by others, titles and names included. It stands as JSON between markers with an id made for that delivery, and is never stored in the thread. The message that opens the turn is T3's own, a notification, so nothing that looks for the user's words finds it. Accepting text from people who cannot otherwise reach this computer is the user's alone: the tool's service method takes no `accept` from an agent. What they accept is one kind of follow: news that only tells does not become news that starts turns without them.
- **A follow across environments only reads.** The follower's server polls `t3_thread_read` over its link, with the link's access. The source learns nothing, needs no newer build and cannot reach back. An older one marks no turns as started by a follow, because its follows start none.
- **Guests get nothing from followed threads.** A guest link covers one thread, but its agent's replies could repeat what it was told about others, so deliveries wait while any link is open. Someone invited by email does not cause this; the owner is told instead.
- **Worktree safety is T3's own.** The checks on switching branches, restoring files and removing worktrees look at every thread in the folder, whoever's it is. Add no rule of our own beside them.
- **State lives in `shared_*` and `thread_follow*` tables created on start**, outside the numbered migrations, so a stock server opens the same database and shows ordinary threads. Never reuse the names `multiplayer_*`: the first builds with sharing left tables of another layout under them.
- **The people list stays readable across releases.** Apps and servers one release apart have to understand each other, so a field in `MultiplayerPeople` keeps its name and form, a new one has a default, only one with a default may go, and an event or link an app does not know is skipped.

### Desktop frontend selection

Only the [native picker](../../apps/desktop/src/window/DesktopFrontendPicker.ts) may grant bridge access
to a new source. Pin a canonical folder or origin plus worktree key. A port can change hands.
[Verify fresh proofs](../../apps/desktop/src/electron/FrontendServer.ts) for connections and assets.
Keep signing keys outside the served tree. The renderer may restore the bundled frontend.

### Reusable dev credential

The [dev token](../operations/00_development.md#reusable-dev-credential) grants admin access on
web dev servers only. Keep signing and revocation independent per host. Never fall back to it
after another credential fails.

## The environment is the filesystem boundary

`filesystem:read` covers the OS user's readable files. [Writes](../../apps/server/src/workspace/WorkspaceFileSystem.ts)
must stay under the workspace root after resolving symlinks.

[Signed assets](../../apps/server/src/assets/AssetAccess.ts) remain valid until expiry after revocation.
Recheck canonical file identity on serve. Only workspace HTML may load additional files beneath
its folder. Exclude hidden paths and links escaping the folder.
