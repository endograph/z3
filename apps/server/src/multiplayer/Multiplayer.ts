// oxlint-disable effecttsgo/node-builtin-import -- the code two people compare must be unpredictable.
import * as NodeCrypto from "node:crypto";

import {
  AuthAccessWriteScope,
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthDiagnosticsReadScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthSourceControlWriteScope,
  AuthStandardClientScopes,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  mcpClientScopes,
} from "@t3tools/contracts/auth";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import {
  type JoinRequest,
  type JoinResponse,
  MemberId,
  type MultiplayerAction,
  type MultiplayerActionResult,
  type MemberThread,
  MultiplayerError,
  type MultiplayerEvent,
  type MultiplayerPeople,
  OWNER_MEMBER_ID,
  type SharedServiceOutput,
  type SharedServiceOutputInput,
} from "@t3tools/contracts/multiplayer";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ExecutionIdentity from "./ExecutionIdentity.ts";
import * as HostHandoff from "./HostHandoff.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import * as SharedServices from "./SharedServices.ts";
import * as SharedThreads from "./SharedThreads.ts";

/** Everything needed to work together, and nothing that configures or shares the environment. */
export const MEMBER_SCOPES: ReadonlyArray<AuthEnvironmentScope> = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  AuthDiagnosticsReadScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
];

const DEVICE_LINK_TTL = Duration.minutes(15);
/** The page redeems it at once; this only covers a slow connection. */
const JOIN_CREDENTIAL_TTL = Duration.minutes(5);
/** The person's own environment redeems it as soon as it has it. */
const LINK_CODE_TTL = Duration.minutes(3);

type Caller = { readonly memberId: MemberId; readonly scopes: ReadonlyArray<AuthEnvironmentScope> };

export class Multiplayer extends Context.Service<
  Multiplayer,
  {
    /** Who is in this environment, as `caller` may see it. */
    readonly people: (caller: Caller) => Effect.Effect<MultiplayerPeople, MultiplayerError>;
    readonly events: (caller: Caller) => Stream.Stream<MultiplayerEvent, MultiplayerError>;
    readonly run: (
      caller: Caller,
      action: MultiplayerAction,
    ) => Effect.Effect<MultiplayerActionResult, MultiplayerError>;
    readonly serviceOutput: (input: SharedServiceOutputInput) => Stream.Stream<SharedServiceOutput>;
    /** What the page behind an invitation link asks for, before it has a session. */
    readonly join: (request: JoinRequest) => Effect.Effect<JoinResponse, MultiplayerError>;
  }
>()("t3/multiplayer/Multiplayer") {}

const fail = (detail: string) => new MultiplayerError({ detail });
const INVITE_GONE: JoinResponse = {
  status: "refused",
  message: "This invitation was already used, was withdrawn, or has expired. Ask for a new one.",
};

export const layer = Layer.effect(
  Multiplayer,
  Effect.gen(function* () {
    const store = yield* MultiplayerStore.MultiplayerStore;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessionStore = yield* SessionStore.SessionStore;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const ownThreads = yield* SharedThreads.OwnThreads;
    const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const terminals = yield* TerminalManager.TerminalManager;
    const services = yield* SharedServices.SharedServices;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const handoff = yield* HostHandoff.HostHandoff;
    // One at a time, so an invitation cannot be opened twice or answered while it is opened.
    const invitations = yield* Semaphore.make(1);

    const isManager = (caller: Caller) =>
      caller.memberId === OWNER_MEMBER_ID && caller.scopes.includes(AuthAccessWriteScope);

    const peopleFor = Effect.fn("Multiplayer.peopleFor")(function* (caller: Caller) {
      const canManage = isManager(caller);
      const sessions = store.isShared()
        ? yield* auth.listSessions().pipe(Effect.mapError(() => fail("Could not list devices.")))
        : [];
      const me = caller.memberId;
      const now = yield* Clock.currentTimeMillis;
      return {
        shared: store.isShared(),
        me,
        canManage,
        members: store.members().map((member) => ({
          ...member,
          problem: member.removed ? null : store.problemOf(member.osUser),
          devices: sessions.filter(
            (session) => MultiplayerStore.memberOfSession(session) === member.id,
          ).length,
        })),
        invites: canManage
          ? store
              .invites()
              .filter(
                (invite) =>
                  (invite.state === "open" || invite.state === "waiting") && invite.expiresAt > now,
              )
              .map((invite) => ({
                id: invite.id,
                name: invite.name,
                osUser: invite.osUser,
                requiresApproval: invite.requiresApproval,
                expiresAt: DateTime.formatIso(DateTime.makeUnsafe(invite.expiresAt)),
                claim:
                  invite.state === "waiting" && invite.code !== null
                    ? { code: invite.code, device: invite.device }
                    : null,
              }))
          : [],
        accounts: canManage
          ? [...store.assignedAccounts()].map(([osUser, name]) => ({ osUser, name }))
          : [],
        servicesUser: store.servicesUser(),
        services: services.list(),
        instructions: store.instructions(),
        problem: store.problemOf(null) ?? store.problemOf(store.servicesUser()),
        links: sessions.flatMap((session) => {
          const link = store.linkSession(session.sessionId);
          if (link?.memberId !== me) return [];
          const { environmentId, label, access } = link;
          return [{ environmentId, label, access, sessionId: session.sessionId }];
        }),
      } satisfies MultiplayerPeople;
    });

    const events: Multiplayer["Service"]["events"] = (caller) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const live = yield* PubSub.subscribe(store.changes);
          const snapshot = Effect.map(peopleFor(caller), (value): MultiplayerEvent => ({
            type: "snapshot",
            people: value,
            threads: store.allThreads(),
            participation: store.allParticipation(),
          }));
          const people = Effect.map(peopleFor(caller), (value): MultiplayerEvent => ({
            type: "people",
            people: value,
          }));
          const devices = sessionStore.streamChanges.pipe(
            Stream.filter(() => store.isShared()),
            Stream.debounce("200 millis"),
            Stream.mapEffect(() => people),
          );
          const changes = Stream.fromSubscription(live).pipe(
            Stream.mapEffect((change) =>
              change.type === "people"
                ? people
                : change.type === "threads"
                  ? snapshot
                  : Effect.succeed<MultiplayerEvent>(change),
            ),
          );
          return Stream.concat(Stream.fromEffect(snapshot), Stream.merge(changes, devices));
        }),
      );

    const accountInUse = (osUser: string) =>
      store.members().some((member) => !member.removed && member.osUser === osUser) ||
      store.servicesUser() === osUser;

    const requireAccount = Effect.fnUntraced(function* (osUser: string) {
      const problem = (yield* store.checkHost([osUser], null)).accounts.get(osUser);
      if (problem !== undefined) return yield* fail(problem);
    });

    /** Whoever gets an account also gets the files and logins its last holder left there. */
    const requireUnusedAccount = (osUser: string, reuse: ReadonlyArray<string> | undefined) => {
      const last = store.assignedAccounts().get(osUser);
      return last === undefined || reuse?.includes(osUser) === true
        ? Effect.void
        : fail(
            `The Linux account "${osUser}" was ${last === null ? "used for shared services" : `${last}'s`}. Its files and logins are still there. Use a new account for someone else, or confirm that it goes back to the same person.`,
          );
    };

    /** An invitation was for the account as it was then, not as its next holder leaves it. */
    const dropInvitesFor = Effect.fnUntraced(function* (osUser: string) {
      for (const invite of store.invites()) {
        if (invite.osUser === osUser) yield* store.deleteInvite(invite.id);
      }
    });

    const pairingFor = (memberId: MemberId, name: string, ttl: Duration.Duration) =>
      auth
        .createPairingLink({
          subject: MultiplayerStore.memberSubject(memberId),
          scopes: MEMBER_SCOPES,
          label: name,
          ttl,
        })
        .pipe(Effect.mapError((error) => fail(error.message)));

    const admit = Effect.fnUntraced(function* (invite: ReturnType<typeof store.invites>[number]) {
      if (accountInUse(invite.osUser)) {
        yield* store.deleteInvite(invite.id);
        return INVITE_GONE;
      }
      const id = MemberId.make(`m${NodeCrypto.randomBytes(5).toString("hex")}`);
      const issued = yield* pairingFor(id, invite.name, JOIN_CREDENTIAL_TTL);
      yield* dropInvitesFor(invite.osUser);
      yield* store.saveMember({ id, name: invite.name, osUser: invite.osUser, removed: false });
      return { status: "ready", credential: issued.credential } satisfies JoinResponse;
    });

    const join: Multiplayer["Service"]["join"] = Effect.fn("Multiplayer.join")(function* (request) {
      const now = yield* Clock.currentTimeMillis;
      const hash = MultiplayerStore.hashToken(
        "invitation" in request
          ? request.invitation
          : "token" in request
            ? request.token
            : request.claim,
      );
      const invite = store
        .invites()
        .find((candidate) =>
          "token" in request || "invitation" in request
            ? candidate.tokenHash === hash && candidate.state === "open"
            : candidate.claimHash === hash,
        );
      if (invite === undefined || !store.isShared()) return INVITE_GONE;
      if (invite.state === "denied") {
        yield* store.deleteInvite(invite.id);
        return {
          status: "refused",
          message: "The owner did not approve this device.",
        } satisfies JoinResponse;
      }
      if (invite.expiresAt <= now) {
        yield* store.deleteInvite(invite.id);
        return INVITE_GONE;
      }
      if ("invitation" in request) {
        const { environmentId, label } = yield* environment.getDescriptor;
        return {
          status: "invited",
          environmentId,
          environment: label,
          owner: store.accountOf(OWNER_MEMBER_ID).label,
          name: invite.name,
          instructions: store.instructions(),
          requiresApproval: invite.requiresApproval,
        } satisfies JoinResponse;
      }
      if ("token" in request) {
        if (!invite.requiresApproval) return yield* admit(invite);
        const claim = MultiplayerStore.newToken();
        const code = String(NodeCrypto.randomInt(0, 1_000_000)).padStart(6, "0");
        yield* store.saveInvite({
          ...invite,
          state: "waiting",
          claimHash: MultiplayerStore.hashToken(claim),
          code,
          device: request.device,
        });
        return { status: "waiting", claim, code } satisfies JoinResponse;
      }
      if (invite.state === "approved") return yield* admit(invite);
      return {
        status: "waiting",
        claim: request.claim,
        code: invite.code ?? "",
      } satisfies JoinResponse;
    }, invitations.withPermit);

    const cutOff = Effect.fn("Multiplayer.cutOff")(function* (memberId: MemberId) {
      const subject = MultiplayerStore.memberSubject(memberId);
      yield* store.dropLinkCodes(memberId);
      const links = yield* auth.listPairingLinks();
      yield* Effect.forEach(
        links.filter((link) => link.subject === subject),
        (link) => auth.revokePairingLink(link.id),
        { discard: true },
      );
      const sessions = yield* auth.listSessions();
      yield* Effect.forEach(
        sessions.filter(
          (session) =>
            session.subject === subject ||
            store.linkSession(session.sessionId)?.memberId === memberId,
        ),
        (session) => auth.revokeSession(session.sessionId),
        { discard: true },
      );
    });

    const stopWork = Effect.fn("Multiplayer.stopWork")(function* (memberId: MemberId) {
      const own = new Set<string>(store.threadsOf(memberId).map((thread) => thread.threadId));
      const quietly = Effect.catchCause((cause) =>
        Effect.logWarning("Could not stop part of a removed member's work.", { memberId, cause }),
      );
      yield* Effect.forEach(
        [...store.openSessions].filter(([, owner]) => owner === memberId),
        ([sessionId]) =>
          providerSessions
            .release({
              providerSessionId: sessionId,
              reason: "manual_shutdown",
              detail: "This person was removed from the environment.",
            })
            .pipe(Effect.andThen(Effect.sync(() => store.openSessions.delete(sessionId))), quietly),
        { concurrency: "unbounded", discard: true },
      );
      yield* Effect.forEach(
        store.threadsOf(memberId),
        ({ threadId }) =>
          orchestrator
            .dispatch({
              type: "thread.stop",
              commandId: CommandId.make(`member-removed:${memberId}:${threadId}`),
              threadId,
              reason: "This person was removed from the environment.",
            })
            // Nothing was running there.
            .pipe(Effect.ignore),
        { discard: true },
      );
      yield* Effect.forEach(
        (yield* terminals.listMetadata).filter((terminal) => own.has(terminal.threadId)),
        (terminal) =>
          terminals
            .close({ threadId: terminal.threadId, terminalId: terminal.terminalId })
            .pipe(quietly),
        { discard: true },
      );
    });

    const remove = Effect.fn("Multiplayer.remove")(function* (memberId: MemberId) {
      const member = store.member(memberId);
      if (member === undefined || memberId === OWNER_MEMBER_ID) {
        return yield* fail("That person is not a member.");
      }
      // First, so nothing new can start while the rest is stopped.
      yield* store.saveMember({ ...member, removed: true });
      const notRevoked = Effect.mapError(() =>
        fail(`Could not sign out ${member.name}'s devices. Remove them again.`),
      );
      yield* cutOff(memberId).pipe(notRevoked);
      yield* stopWork(memberId);
      yield* ExecutionIdentity.endAccount(member.osUser);
      // A pairing link redeemed during the first pass has a session by now.
      yield* cutOff(memberId).pipe(notRevoked);
    });

    const manage = Effect.fn("Multiplayer.manage")(function* (
      action: Extract<
        MultiplayerAction,
        {
          type:
            | "share"
            | "instructions.set"
            | "invite"
            | "invite.revoke"
            | "invite.answer"
            | "member.remove";
        }
      >,
    ) {
      switch (action.type) {
        case "share": {
          const others = store
            .members()
            .flatMap((member) =>
              member.removed || member.id === OWNER_MEMBER_ID ? [] : member.osUser,
            );
          if (
            action.osUser === action.servicesUser ||
            others.includes(action.osUser) ||
            others.includes(action.servicesUser)
          ) {
            return yield* fail(
              "Each person, and shared services, need a Linux account of their own.",
            );
          }
          if (action.expectUnused === true && !store.isShared() && (yield* store.hasThreads)) {
            return yield* fail(
              "Someone already works in this environment, so it was not prepared for sharing. Nothing changed. Turn on sharing in its own settings if you mean it.",
            );
          }
          if (action.osUser !== store.member(OWNER_MEMBER_ID)?.osUser) {
            yield* requireUnusedAccount(action.osUser, action.reuseAccounts);
          }
          if (action.servicesUser !== store.servicesUser()) {
            yield* requireUnusedAccount(action.servicesUser, action.reuseAccounts);
          }
          const checked = yield* store.checkHost([action.osUser, ...others], action.servicesUser);
          const problem =
            checked.environment ??
            checked.accounts.get(action.osUser) ??
            checked.accounts.get(action.servicesUser);
          if (problem != null) return yield* fail(problem);
          yield* dropInvitesFor(action.osUser);
          yield* dropInvitesFor(action.servicesUser);
          yield* store.share(
            { name: action.name, osUser: action.osUser },
            action.servicesUser,
            checked,
          );
          return {};
        }
        case "instructions.set":
          if (!store.isShared()) return yield* fail("Turn on sharing first.");
          yield* store.setInstructions(action.text.trim());
          return {};
        case "invite": {
          if (!store.isShared()) return yield* fail("Turn on sharing first.");
          yield* requireAccount(action.osUser);
          if (accountInUse(action.osUser)) {
            return yield* fail(`"${action.osUser}" already belongs to someone here.`);
          }
          yield* requireUnusedAccount(action.osUser, action.reuseAccounts);
          const earlier = store.invites().find((candidate) => candidate.id === action.replaces);
          if (earlier !== undefined && earlier.state !== "open") {
            return yield* fail("Someone opened that link already. Answer them first.");
          }
          const token = MultiplayerStore.newToken();
          const expiresAt = (yield* Clock.currentTimeMillis) + action.ttlMinutes * 60_000;
          const inviteId = NodeCrypto.randomUUID();
          yield* store.saveInvite({
            id: inviteId,
            tokenHash: MultiplayerStore.hashToken(token),
            name: action.name,
            osUser: action.osUser,
            requiresApproval: action.requiresApproval,
            expiresAt,
            claimHash: null,
            code: null,
            device: "",
            state: "open",
          });
          if (earlier !== undefined) yield* store.deleteInvite(earlier.id);
          return {
            token,
            inviteId,
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAt)),
          };
        }
        case "invite.revoke":
          yield* store.deleteInvite(action.inviteId);
          return {};
        case "invite.answer": {
          const invite = store.invites().find((candidate) => candidate.id === action.inviteId);
          if (invite?.state !== "waiting" || invite.code !== action.code) {
            return yield* fail("That request changed. Check the code again.");
          }
          yield* store.saveInvite({ ...invite, state: action.approve ? "approved" : "denied" });
          return {};
        }
        case "member.remove":
          yield* remove(action.memberId);
          return {};
      }
    });

    const openOwnThread = (thread: MemberThread, me: MemberId) =>
      ownThreads
        .open(thread, me, {
          commandId: CommandId.make(`own-thread:${NodeCrypto.randomUUID()}`),
          creationSource: "web",
        })
        .pipe(
          Effect.map((own) => own.threadId),
          Effect.mapError((error) =>
            fail(
              // Our own refusal says why; its wrapper only names the command.
              error._tag === "OrchestratorCommandRejectedError" && error.cause instanceof Error
                ? error.cause.message
                : error.message,
            ),
          ),
        );

    const run: Multiplayer["Service"]["run"] = Effect.fn("Multiplayer.run")(
      function* (caller, action) {
        const me = caller.memberId;
        if (me !== OWNER_MEMBER_ID && store.member(me)?.removed !== false) {
          return yield* fail("You no longer have access to this environment.");
        }
        switch (action.type) {
          case "host.open":
            if (!isManager(caller)) return yield* fail("Only the owner can do that.");
            return { token: yield* handoff.open(action.turnItemId) };
          case "share":
          case "instructions.set":
          case "invite":
          case "invite.revoke":
          case "invite.answer":
          case "member.remove":
            if (!isManager(caller)) return yield* fail("Only the owner can do that.");
            return yield* action.type === "member.remove"
              ? manage(action)
              : invitations.withPermit(manage(action));
          case "device.link": {
            const memberId = action.memberId ?? me;
            if (memberId !== me && !isManager(caller)) {
              return yield* fail("You can only link your own devices.");
            }
            if (memberId === OWNER_MEMBER_ID) {
              if (!isManager(caller)) return yield* fail("Only the owner can do that.");
              const issued = yield* auth
                .createPairingLink({ scopes: AuthStandardClientScopes, ttl: DEVICE_LINK_TTL })
                .pipe(Effect.mapError((error) => fail(error.message)));
              return { token: issued.credential, expiresAt: DateTime.formatIso(issued.expiresAt) };
            }
            const member = store.member(memberId);
            if (member === undefined || member.removed) {
              return yield* fail("That person is not a member.");
            }
            const issued = yield* pairingFor(memberId, member.name, DEVICE_LINK_TTL);
            return { token: issued.credential, expiresAt: DateTime.formatIso(issued.expiresAt) };
          }
          case "link.begin": {
            if (!store.isShared()) return yield* fail("This environment is not shared.");
            // A link is one more way to use what this session may do.
            if (!mcpClientScopes(action.access).every((scope) => caller.scopes.includes(scope))) {
              return yield* fail("This device cannot start work here, so a link cannot either.");
            }
            if (action.environmentId === (yield* environment.getDescriptor).environmentId) {
              return yield* fail("An environment cannot link to itself.");
            }
            const issued = yield* auth
              .issuePairingCredential({
                access: action.access,
                purpose: "peer-link",
                label: `Link · ${action.label}`,
              })
              .pipe(Effect.mapError((error) => fail(error.message)));
            yield* store.bindLinkCode(
              MultiplayerStore.hashLinkCode(issued.credential),
              {
                memberId: me,
                environmentId: action.environmentId,
                label: action.label,
                access: action.access,
              },
              LINK_CODE_TTL,
            );
            return { token: issued.credential, expiresAt: DateTime.formatIso(issued.expiresAt) };
          }
          case "participation.set": {
            if (!store.isShared()) return {};
            const thread = yield* store.memberThread(action.threadId);
            yield* store.claimThread(thread);
            if (!action.joined) {
              yield* ownThreads
                .leave(thread, me)
                .pipe(Effect.mapError((error) => fail(error.message)));
              return {};
            }
            // First, so that whoever cannot have a thread yet has not joined either.
            const threadId = yield* openOwnThread(thread, me);
            yield* store.setParticipation({
              conversationId: thread.conversationId,
              memberId: me,
              joined: true,
            });
            return { threadId };
          }
          case "thread.own": {
            if (!store.isShared()) return { threadId: action.threadId };
            const thread = yield* store.memberThread(action.threadId);
            if (thread.memberId === me) return { threadId: action.threadId };
            return { threadId: yield* openOwnThread(thread, me) };
          }
          case "service.start":
            if (!store.isShared()) return yield* fail("Turn on sharing first.");
            return { serviceId: yield* services.start(action.threadId, action.run, me) };
          case "service.restart":
            yield* services.restart(action.serviceId, me);
            return {};
          case "service.stop":
            yield* services.stop(action.serviceId);
            return {};
          case "service.dismiss":
            yield* services.dismiss(action.serviceId);
            return {};
        }
      },
    );

    return Multiplayer.of({
      people: peopleFor,
      events,
      run,
      join,
      serviceOutput: (input) => services.output(input.serviceId),
    });
  }),
).pipe(Layer.provide(SharedServices.layer));
