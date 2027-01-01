# Environment authentication

The environment issues its own sessions and enforces their capabilities. Cloud identity and relay
credentials belong to a separate trust boundary, described in [T3 Connect](./06_t3-connect.md). A relay
token is never an environment login. See [SECURITY.md](../../SECURITY.md) for the overall threat
model.

## Scoped sessions and delegation

- **Narrowing only.** Pairing delegates a set of scopes. Exchanging a bootstrap credential can
  narrow a grant, never widen it. Client labels and device metadata have no authorization role.
- **`access:write` hands out what the session holds and revokes anything.** Every route that
  returns a credential to the caller requires `access:write` and every scope that credential
  carries: a pairing link, an MCP sign-in approval, a link code from a linked environment, and a
  guest link (which reads a thread). Revoking is not capped by the caller's scopes. Admitting a
  T3 Connect device is not delegation; see [T3 Connect](./06_t3-connect.md).
- **Why the default grant includes management scopes.** `terminal:operate` and
  `orchestration:operate` already grant OS-user execution (which can invoke `t3 auth session issue`),
  so withholding access or relay management from the default grant would not be a real boundary.
  Narrower clients receive explicit scopes.
- **No recoverable secrets in read models.** Only the creation response returns a raw pairing
  credential; access listings expose metadata only.
- **A device key groups, it does not prove.** Access listings name the key a session is bound to
  (a hash of its public half), so a client can show one device's sessions on several environments
  together. Each environment reports its own keys and could name one that never connected to it.
  Clients therefore use a shared key only to group rows: a revoke goes to the environments the
  user confirmed by name and to no other. Revoking a session bound to a key ends every session of
  that key on that environment; one without a key ends alone.
- **DPoP binding.** Browser cookies, bearer tokens, and DPoP tokens share the scoped session model.
  DPoP binds tokens to a client proof key; an invalid proof must fail rather than fall back to
  bearer auth. Plain paired DPoP sessions renew in place so live sockets and Sharing & access rows
  stay stable; T3 Connect and CLI sessions never self-renew so revoking/unlinking cuts them off.
  During a T3 Connect outage the host can [issue the next one itself](./06_t3-connect.md).
  The desktop app holds the host's local bootstrap secret and replaces an expiring or revoked local
  session automatically.
- **WebSocket tickets and per-RPC authorization.** Bearer and DPoP clients mint short-lived tickets
  over authenticated HTTP so long-lived tokens never appear in socket URLs. DPoP RPC tickets stay
  proof-key bound at upgrade. A successful handshake grants no extra authority: every RPC declares
  and checks its required scope in [`RpcAuthorization.ts`](../../apps/server/src/auth/RpcAuthorization.ts).
- **Secret references need `providers:manage`.** A request that names a secret for the server to
  read needs `providers:manage` on top of its method's scope, whether the reference is saved in
  settings or used once, as in a secret request answered with a reference. Typed values need only
  the method's scope. Clients hide the secret provider picker from sessions without it.
- **Project scripts need `orchestration:operate`.** The host runs a saved project script itself,
  on worktree creation and on settle, so saving one needs `orchestration:operate` on top of
  `settings:write`, whether it arrives in a settings patch or a project update. A scheduled
  task's gate script is the same kind of host command and rides on the task's
  `orchestration:operate` save; agents cannot set one because MCP `schedule_task` omits it.
- **Backward-compatible scope evolution.** Token exchange intersects requested scopes with the
  pairing grant, dropping retired/unknown names and failing before consuming a link if none remain.
  Stored grants are never expanded when scopes split. Auth responses preserve legacy `scopes`
  alongside exact `permissions` so older clients and servers stay compatible.

## Non-standard principals

- **Guest links are not sessions.** [GuestShareService](../../apps/server/src/guest/GuestShareService.ts)
  issues HMAC tokens bound to one share in the thread projection—never `SessionStore` rows—so no
  RPC, WebSocket, or MCP route can accept one. Closing, replacing, or archiving the share revokes
  every token. Guest routes also require T3 Connect to still serve the link's hostname (never rely
  on the request `Host` header alone). A thread's `guestShare` holds one link and released clients read
  it, so further links live in [a table of their own](../../apps/server/src/guest/threadLinks.ts) that
  those clients do not see. Whoever asks whether a guest may be reading must check both.
- **MCP clients (`mcp-client`) are a separate audience.** Outside agents authenticate on `/mcp` via
  PKCE OAuth ([McpOAuth](../../apps/server/src/auth/McpOAuth.ts)), with stateless client
  registration so unauthenticated callers cannot grow server state. Users grant read-only access or
  a runtime-mode ceiling rather than raw scopes. Every non-`/mcp` HTTP and WebSocket route rejects
  `mcp-client` sessions except for the thread relay, client pairing, commons Git bridge and personal tools routes
  restricted to [peer links](./05_remote.md#peer-links). Every MCP tool must statically declare its access level in
  [`McpToolAccess.ts`](../../apps/server/src/mcp/McpToolAccess.ts), and thread-only tools must still
  refuse outside callers in handlers—hiding from tool listings is only discovery. A workflow run
  picks its own modes, so only a caller at the broadest mode a thread may run in here (full access,
  or an administrator's ceiling below it) can start or change runs, change what workflows store, or
  read webhook paths. Narrower callers can still read runs.
- **Local MCP commands belong to one provider session.** Only its current credential can use its
  gateway routes. Worktrees of the same project share discovery replies on disk. Keep credentials,
  command arguments and environment settings out of those files.
- **A project's worktree layout commands run only as a person approved them.** The commands come
  from the project folder's `t3.json` and run as the server's OS user, so each runs only after a
  client session holding `terminal:operate` approved its exact text for that project.
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts) is the only place they run and
  checks the approval, managed policy, and who asked at every run. Recording an approval is a
  client RPC only: `t3code/no-layout-command-approval-writes` keeps the write side out of every
  other module, MCP tools included. For an agent's own worktree request, a thread below Full access
  gets neither these commands nor the project's setup script, approved or not. The asking thread's
  modes are read when each is about to run, a thread recorded above the administrator's
  `maxRuntimeMode` is not in Full access, and neither is an asking thread that can no longer be
  read. A command that waited for another one's turn is checked again, who asked, file and
  approval, before it starts; one refused then ran nothing, so the project's `remove` does not run
  for it either.
- **A repository's push hooks run for an agent below Full access only as a person approved
  them.** `pull_request_create` pushes as the server's OS user, and Git would run the checkout's
  `pre-push` and `reference-transaction` hooks, which the agent may have written. By the rule
  above for who is in Full access, a thread below it gets every Git command of that call with
  hooks off (`GitVcsDriver.RepositoryHooks`), except the push itself once a person approved the
  hooks by a digest of their contents. Hooks are the files in the hooks directory and the ones
  Git's configuration defines (`hook.<name>.command` with `hook.<name>.event`, which Git 2.54 and
  later run, read from every configuration file Git reads and whatever those include). Off means
  `-c core.hooksPath=/dev/null` on the command line, which every supported Git honors, and
  `hook.<name>.enabled=false` for each configured hook. The driver reads the hooks again as its
  last step before starting that push. If they are not the approved ones, nothing is pushed and
  the person is asked about the hooks as they are now; if none is left to run, the push goes ahead
  with hooks off and no request. A hook file or a setting that cannot be read (anything but a
  missing file) fails the push: unknown never counts as no hook.
  The approved push gets a hooks directory of its own for as long as it runs, made under
  `push-hooks` in the server's state directory (outside every checkout, and not the system temp
  directory), holding one launcher per approved hook that starts the hook by its own path (so
  husky's `$0`-relative lookups still work); a file that appears among the repository's hooks
  during the push is not run, and every configured hook but the approved ones is disabled. Git
  skips a hook file it may not execute and pushes without it, so before Git starts the driver
  writes one more script there the same way and runs it. Unless that script ran and exited 0
  (the directory is on a `noexec` mount, the run was refused, or it did not end in time), nothing
  is pushed and the tool says the hooks could not be started. That is checked for the launchers
  only: a hook the launcher cannot start in turn fails the push in Git, as any failing hook does.
  Windows has no such permission and is not checked. The digest covers what it names and no more: each configured
  hook's name, command and the points of the push that start it, each hook file Git starts and, where that file is the shim husky 9
  and Vite+ install (`. "$(dirname "$0")/h"`), the runner `h` beside it and the script of the
  hook's name one directory up, such as `.husky/pre-push`. A named file edited after that last
  read and before Git starts it runs as edited, as does a configured hook added in that time.
  Only hooks are limited: other programs Git's configuration can name for a push, such as
  `core.sshCommand`, a credential helper or a remote helper, run as configured.
  The tool asks by MCP elicitation
  ([`McpClientInput`](../../apps/server/src/mcp/McpClientInput.ts)): a sessionless client is
  answered with the request and calls the tool again with the reply, so a handler that asks must
  be safe to run from the start twice. It reads that reply before any push
  (`McpClientInput.answered`): a decline pushes nothing, whatever the hooks are by then. A call
  asks at most three times; the request's state carries the count, so it holds across a
  sessionless client's calls. A client that cannot be asked gets the push with hooks off.
  The Claude and Codex adapters never answer a request T3 Code's own tool made, whatever the
  turn's runtime mode and whatever was allowed for the session: it always reaches the person.
  In those threads the approval is the person's answer in the app, not the client's reply. The
  request is kept with the thread's MCP session under an id of its own and the state it was
  asked for; the adapter, which receives the person's pending-request response, leaves the
  answer with the thread's requests that ask that message; and the tool pushes only when the
  request the reply names (by the id in its state) holds an approval for that state. That reads
  the request once and ends it. A reply of "accept" for a request the person did not approve,
  or one that is gone because the server restarted or the thread's session was replaced, pushes
  nothing: the tool fails saying T3 Code has no approval from the person, and the next call
  asks again. A decline or cancel in the reply pushes nothing whatever the app recorded.
  For a client T3 Code shows no request for (an outside MCP client that declared elicitation,
  or a provider whose adapter does not pass on the person's answer), the client's reply is all
  there is and is taken as the person's answer.
  What those files go on to run, such as a package script or a file they source, is not part of
  the digest, so an approval is for the named files and not for everything the push executes.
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
device key or email. The pinned attester binds its issuer and subject to the email,
environment, nonce and transport key. Keep that issuer and subject together. Never infer it from a name, Linux account,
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
- **A commons with its own sign-in is closed by default.** Its owner chose an OpenID Connect service, at the first start or later with `t3 commons-sign-in`. [`CommonsSignIn`](../../apps/server/src/multiplayer/CommonsSignIn.ts) wraps `EnvironmentAuth` and refuses every session and pairing code that [`signInRecords`](../../apps/server/src/multiplayer/signInRecords.ts) does not list, codes before they are spent. A new way in therefore fails until it records what it is. `t3` commands that make a session for themselves record it with [`admitHostSession`](../../apps/server/src/multiplayer/signInRecords.ts). Links and approved outside apps have lists of their own, and guest links use no session, so they are refused separately.
- **A change of the sign-in leaves no way in from before.** People are matched by email at the new service, where an old one may be someone else's, so the owner sees and confirms the list: nothing in the code can tell. [`changeSignIn`](../../apps/server/src/multiplayer/changeSignIn.ts) does it in one transaction that only runs while no server does, since a server keeps the settings in memory. Each sign-in ignores what only the other uses, so anything left would work again after a change back. A new kind of session, code or link must therefore end there too. Sessions are revoked and not deleted, because whose a thread is can depend on the link it came by. Replaced addresses are kept in `shared_replaced_emails`, or an old `--allow` would invite whoever has one now. Someone whose work the confirmed-email rule has stopped (`mayWork`) becomes `pending`, as an active grant would let their schedules go on. A link waits only for someone who can sign in; the linked side gives up any other. The client secret is a file, so its name depends on the service and client: the new one is written before the transaction and the old one removed after it.
- **The service says who someone is, and the commons who belongs.** An invited email matches once, and only with `email_verified: true`. From then on the person is the account, `iss` and `sub`, whatever its email becomes: `verified_email` follows it, while `require_email` stays as invited, or the next start with the same `--allow` would invite whoever has the old address by then. What the service answers can hold tokens and is never logged, `error_description` included. A client takes a callback only for the attempt it started, by exact `state` and once; any other is dropped unsent. The return also names the key that started the attempt, and an app must drop one that names any key but its own: all commons share its callback, so a hostile one can hand its people a sign-in that it started at another commons, and would get their code. Environment ids and origins cannot tell, as it may claim any ([`memberEnrollment.ts`](../../packages/client-runtime/src/memberEnrollment.ts)).
- **A sign-in has one fixed end.** `SessionStore` works it out when the session is made, as the earlier of the sign-in's and the membership's, and no renewal moves it. A device that signs in again replaces its own earlier session, found by its key. A link has no end of its own there: `isLinkActive` asks for any current sign-in of its person, and the refusal has the reason `commons_sign_in_required`, so the linked side waits instead of giving the link up. Schedules use `isActive`, which does not ask. Clients stop renewing once `expires_in` reaches `session_expires_in`, and park the connection until the person signs in, since a retry could never succeed.
- **An unfinished sign-in leaves nothing on disk.** Anyone can start one, so its DPoP proof is recorded only once the person is let in, and each attempt brings the service one code, counted in memory. The server signs what an attempt has to remember into `state`, and derives the PKCE verifier and the nonce from it with a key that lives as long as the process. They need different labels, since the ID token shows the nonce. What it remembers includes the return address. `/sign-in` sends the code only there: to an app's own `<scheme>://attest`, which [`isAppSignInCallback`](../../packages/shared/src/signInCallback.ts) keeps apart from web addresses, or to `/pair` at the commons's public address. `state` is spent in the transaction that lets the person in, and requests to the service stay outside of it. That transaction calls `PairingGrantStore` directly, because `createPairingLink` waits for a lock whose holder may be waiting for the database.
- **The server's operator names the addresses people sign in at, never a request.** They come from `--public-url`, which a commons keeps, and `T3CODE_EMAIL_ORIGINS`. `T3CODE_PUBLIC_URL` never replaces a kept one, since `service.env` repeats it on every start. The sign-in service shows such an address to the person and returns them to it, and a visitor writes the request's headers. A commons from before the option starts without one, with a warning, since an update must not take it down.
- **An address below onz3.app is a shared site.** `t3 serve --public-url auto` gets one from [our own service](../../infra/relay/commons-addresses.md), with a Cloudflare Tunnel and connector of its own beside T3 Connect's. Another commons there is the same site to a browser: `SameSite` does not keep its pages out, and it can set cookies for the common domain. So [`sessionCookieNames`](../../apps/server/src/auth/utils.ts) uses `__Host-` names at these addresses and reads no other. Ask it for the name wherever a session cookie is read or written, and never add another cookie without the prefix. A neighbor's page can also cause reads that carry our cookies and no `Origin`; `isFromNeighbor` refuses those. The tunnel's token is a secret everyone in the commons can read, which is why it can be renewed.
- **One pinned service signs beta passes and email proofs with the same keys.** Only the token type and claims tell them apart, so both readers must check the type. The gate is the app's own sign-in; a server never asks for a pass, as a commons may trust another service than the app that joins it. [`signInService`](../../apps/server/src/multiplayer/signInService.ts) still takes its trusted service from the same build values. Settings replace the build's pins as a pair; mixing them would accept one service's key under another's name.
- **Requiring a confirmed email is one check in front of every session.** [`EmailChecks`](../../apps/server/src/multiplayer/EmailChecks.ts) wraps `EnvironmentAuth` and `SessionStore`, so a new route or stream needs no check of its own, and `needsEmail` in [`grants.ts`](../../apps/server/src/multiplayer/grants.ts) covers every way in. Only a refusal by the sign-in service, or 72 hours without a good answer, may close it; whatever is no clear answer counts as an outage. After a refusal the person's running work stops, as for someone removed, though nothing is deleted and it is undone when they are listed again. After an outage their agents and scheduled work go on. The owner is never checked, because their sessions prove no email and nobody else could turn the setting off. People are bound to the issuer that vouched for them, so another issuer makes everyone confirm again rather than trusting an old answer. In a commons with its own sign-in the rule is always off: `emailAttestersOf` gives it no email service, so nothing can turn it on, ask about anyone or hold them. There `CommonsSignIn` is the check in front of every session, and `EmailChecks` only passes through; elsewhere it is the other way around.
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

The [native picker](../../apps/desktop/src/window/DesktopFrontendPicker.ts) authorizes code and future edits to run with the desktop bridge and the existing app origin. Keep this decision outside renderer IPC, synced settings, deep links and agent tools. The desktop preference pins a canonical build folder or a development server origin and worktree public key. A URL alone cannot establish which checkout now owns a port.

The [Vite plugin](../../apps/web/vite/desktopFrontend.ts) keeps its signing key outside the served tree. The [desktop proxy](../../apps/desktop/src/electron/FrontendServer.ts) verifies fresh proofs for the connection and assets before serving them on the desktop origin. Vite hot reload notifications use the normal WebSocket, so use a trusted network. After a disconnect, the desktop keeps the override and reconnects only to the same pinned key. Once it installs the new instance, new requests reject the old one; per-request challenges already stop replayed proofs. The renderer can check whether an override is active and restore the bundled frontend. Only the native picker can select a new source.

### Reusable dev credential

Web development servers can accept a fixed `T3CODE_DEV_AUTH_TOKEN` across worktrees and ports on one
hostname (see the [development runbook](../operations/00_development.md#reusable-dev-credential)). It
grants administrative access and is ignored by desktop and non-development servers.

Each environment hashes the value into its own database record and keeps independent SQLite state,
signing keys, and revocation state. Normal credentials always take precedence: a rejected normal
credential never falls back to the reusable dev credential.

## The environment is the filesystem boundary

Projects are organizational boundaries, not filesystem sandboxes. `filesystem:read` permits reading
any file the server's OS user can read (for example, artifacts an agent writes in a temp directory,
or a folder a worktree links in from outside it). Writes stay inside the workspace root, symlinks
included; see [`WorkspaceFileSystem.ts`](../../apps/server/src/workspace/WorkspaceFileSystem.ts).

Signed asset URLs are bearer credentials for a single canonical file, rechecked by device/inode
identity on serve ([`AssetAccess.ts`](../../apps/server/src/assets/AssetAccess.ts)). They never
grant access to sibling files, with one exception: the URL of an HTML page opened from a workspace
also serves the files that page loads (styles, scripts, images, media, fonts and other pages) from
the page's own folder and the folders below it. It serves no hidden file, and no file that a link
in that folder points to outside it. Because `filesystem:read` is checked only at mint time, an
issued URL remains valid until it expires even if the session or grant is revoked.
