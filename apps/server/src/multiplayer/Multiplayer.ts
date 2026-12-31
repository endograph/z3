// oxlint-disable effecttsgo/node-builtin-import -- a person's id is part of their credential.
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
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthStandardClientScopes,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  mcpClientScopes,
} from "@t3tools/contracts/auth";
import { CommandId, type AuthSessionId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type EmailRule,
  MemberId,
  type MultiplayerAction,
  type MultiplayerActionResult,
  MultiplayerError,
  type MultiplayerEvent,
  type MultiplayerPeople,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import { emailOrigins } from "./emailOrigins.ts";
import * as EmailChecks from "./EmailChecks.ts";
import { emailAttestersOf } from "./signInService.ts";
import {
  addGrant,
  authorizeDeviceLink,
  bindActiveGrantPairing,
  emailHolder,
  enrollmentLink,
  memberEmails,
  revokeKey,
} from "./grants.ts";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { runAs } from "./CurrentPerson.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import * as PersonalAccounts from "./PersonalAccounts.ts";
import * as SharedThreads from "./SharedThreads.ts";
import {
  beginFollowLink,
  followSessions,
  invite,
  invitedThreads,
  inviteContacts,
  inviteEntries,
  inviteLink,
  isInvitedId,
  removeInvite,
} from "./threadInvites.ts";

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
/** Someone else has to get this one first. */
const NEW_PERSON_LINK_TTL = Duration.days(1);
/** The person's own environment redeems it as soon as it has it. */
const LINK_CODE_TTL = Duration.minutes(3);

type Caller = {
  readonly sessionId?: string;
  readonly memberId: MemberId;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
};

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
  }
>()("t3/multiplayer/Multiplayer") {}

const fail = (detail: string) => new MultiplayerError({ detail });

export const layer = Layer.effect(
  Multiplayer,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessionStore = yield* SessionStore.SessionStore;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const joins = yield* SharedThreads.SharedThreadJoins;
    const terminals = yield* TerminalManager.TerminalManager;
    const accounts = yield* PersonalAccounts.PersonalAccounts;
    const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const providerAuth = yield* ProviderAuthService.ProviderAuthService;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const guestShares = yield* GuestShareService.GuestShareService;
    const emailChecks = yield* EmailChecks.EmailChecks;
    // Wrong settings stop the server in `Enrollment`.
    const attesters = yield* emailAttestersOf(store).pipe(Effect.orElseSucceed(() => []));
    const { origins, isMissing } = yield* emailOrigins;
    // The owner's own service checks an email when its person signs in, and lets no one else in.
    const hasOwnSignIn = store.ownSignIn() !== undefined;
    const canInvite = hasOwnSignIn || (attesters.length > 0 && origins.size > 0);
    const isAddressMissing = attesters.length > 0 && isMissing;

    const isManager = (caller: Caller) =>
      caller.memberId === OWNER_MEMBER_ID && caller.scopes.includes(AuthAccessWriteScope);

    const canEnrollDevices = (caller: Caller) =>
      (caller.memberId === OWNER_MEMBER_ID ? AuthStandardClientScopes : MEMBER_SCOPES).every(
        (scope) => caller.scopes.includes(scope),
      );

    const emailRuleFor = Effect.fnUntraced(function* (caller: Caller) {
      const required = store.emailIssuer() !== undefined;
      const own = yield* emailChecks.standing(caller.memberId);
      const iso = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));
      return {
        required,
        ...(own?.state === "due" ? { confirmBy: iso(own.until) } : {}),
        ...(isManager(caller)
          ? {
              unconfirmed: (yield* emailChecks.unconfirmed).map(({ until, ...person }) => ({
                ...person,
                ...(required && person.state === "due" ? { until: iso(until) } : {}),
              })),
            }
          : {}),
      } satisfies EmailRule;
    });

    const peopleFor = Effect.fn("Multiplayer.peopleFor")(function* (caller: Caller) {
      const canManage = isManager(caller);
      const sessions = store.isShared()
        ? yield* auth.listSessions().pipe(Effect.mapError(() => fail("Could not list devices.")))
        : [];
      const me = caller.memberId;
      const keys =
        canManage && store.isShared()
          ? yield* sql<{
              member_id: MemberId;
              key_id: string;
            }>`SELECT k.member_id,k.key_id FROM shared_grant_keys k
              JOIN shared_grants g ON k.grant_id=g.grant_id
              WHERE k.revoked_at IS NULL AND g.revoked_at IS NULL AND
              (g.require_key=0 OR EXISTS(SELECT 1 FROM shared_grant_keys other
                WHERE other.grant_id=g.grant_id AND other.key_id!=k.key_id AND other.revoked_at IS NULL))`.pipe(
              Effect.mapError(() => fail("Could not list member keys.")),
            )
          : [];
      const emails =
        canManage && store.isShared()
          ? yield* memberEmails(sql).pipe(Effect.mapError(() => fail("Could not list emails.")))
          : new Map<MemberId, string>();
      return {
        shared: store.isShared(),
        me,
        canManage,
        members: store.members().map((member) => ({
          ...member,
          ...(emails.has(member.id) ? { email: emails.get(member.id)! } : {}),
          ...(canManage
            ? { removableKeys: keys.filter((k) => k.member_id === member.id).map((k) => k.key_id) }
            : {}),
          devices: sessions.filter(
            (session) => MultiplayerStore.memberOfSession(session) === member.id,
          ).length,
        })),
        instructions: store.instructions(),
        purpose: store.purpose(),
        ...(store.isShared() && !hasOwnSignIn ? { emailRule: yield* emailRuleFor(caller) } : {}),
        ...(canEnrollDevices(caller) && store.isShared()
          ? {
              devices: sessions.flatMap((session) =>
                MultiplayerStore.memberOfSession(session) !== me ||
                session.client.deviceType === "bot"
                  ? []
                  : [
                      {
                        sessionId: session.sessionId,
                        label:
                          session.client.label ??
                          ([session.client.browser, session.client.os]
                            .filter(Boolean)
                            .join(" · ") ||
                            session.client.deviceType),
                        current: session.sessionId === caller.sessionId,
                        connected: session.connected,
                        lastSeen: DateTime.formatIso(session.lastConnectedAt ?? session.issuedAt),
                      },
                    ],
              ),
            }
          : {}),
        links: sessions.flatMap((session) => {
          const link = store.linkSession(session.sessionId);
          if (link?.memberId !== me) return [];
          const { environmentId, label, access } = link;
          return [
            {
              environmentId,
              label,
              access,
              sessionId: session.sessionId,
              enrollDevices: link.enrollDevices === true,
            },
          ];
        }),
        apps: sessions.flatMap((session) => {
          const app = store.appSession(session.sessionId);
          return app === undefined
            ? []
            : [
                {
                  sessionId: session.sessionId,
                  ...app,
                  connectedAt: DateTime.formatIso(session.issuedAt),
                },
              ];
        }),
      } satisfies MultiplayerPeople;
    });

    // Read after subscribing so a queued change cannot roll back the snapshot.
    const watchEvent = (memberId: MemberId, threadId: ThreadId) =>
      Effect.map(store.watches(memberId, threadId), (rows): MultiplayerEvent => ({
        type: "watch",
        threadId,
        seen: rows[0]?.seen ?? null,
      }));

    const accessFor = Effect.fn("Multiplayer.accessFor")(
      function* (caller: Caller) {
        const isOwner = caller.memberId === OWNER_MEMBER_ID;
        const invited = yield* inviteEntries(sql, isOwner);
        return {
          type: "access",
          entries: [...invited, ...(yield* guestShares.links)],
          contacts: isOwner ? yield* inviteContacts(sql) : [],
          canShare: isManager(caller) && !hasOwnSignIn,
          canInvite,
          ...(isOwner && isAddressMissing ? { emailOriginMissing: true } : {}),
        } satisfies MultiplayerEvent;
      },
      Effect.mapError(() => fail("Could not list who can open threads.")),
    );

    /** All that someone invited to single threads is told: which they are, and what they watch. */
    const invitedEvents = (id: MemberId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const live = yield* PubSub.subscribe(store.changes);
          const invited = invitedThreads(sql, id).pipe(
            Effect.map((threadIds): MultiplayerEvent => ({ type: "invited", threadIds })),
            Effect.mapError(() => fail("Could not list your threads.")),
          );
          const people = Effect.gen(function* () {
            return {
              shared: false,
              me: id,
              canManage: false,
              members: [],
              instructions: "",
              links: [],
              apps: [],
              ...(store.emailIssuer() === undefined
                ? {}
                : { emailRule: yield* emailRuleFor({ memberId: id, scopes: [] }) }),
            } satisfies MultiplayerPeople;
          });
          const snapshot = Effect.gen(function* () {
            const watches = yield* store.watches(id);
            return {
              type: "snapshot",
              people: yield* people,
              threads: [],
              watches,
            } satisfies MultiplayerEvent;
          });
          const changes = Stream.fromSubscription(live).pipe(
            Stream.filter(
              (change) =>
                change.type === "access" ||
                change.type === "people" ||
                (change.type === "watch" && change.memberId === id),
            ),
            Stream.mapEffect((change) =>
              change.type === "watch"
                ? watchEvent(id, change.threadId)
                : change.type === "people"
                  ? Effect.map(people, (value): MultiplayerEvent => ({
                      type: "people",
                      people: value,
                    }))
                  : invited,
            ),
          );
          // First, so that a client never takes the environment for one of its own in between.
          return Stream.concat(Stream.fromEffect(invited), Stream.fromEffect(snapshot)).pipe(
            Stream.concat(changes),
          );
        }),
      );

    const events: Multiplayer["Service"]["events"] = (caller) =>
      isInvitedId(caller.memberId) ? invitedEvents(caller.memberId) : memberEvents(caller);

    const memberEvents: Multiplayer["Service"]["events"] = (caller) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const live = yield* PubSub.subscribe(store.changes);
          const syncWatches =
            caller.memberId !== MultiplayerStore.NOBODY &&
            caller.scopes.includes(AuthOrchestrationOperateScope);
          const snapshot = Effect.gen(function* () {
            return {
              type: "snapshot",
              people: yield* peopleFor(caller),
              threads: store.allThreads(),
              ...(syncWatches ? { watches: yield* store.watches(caller.memberId) } : {}),
            } satisfies MultiplayerEvent;
          });
          const people = Effect.map(peopleFor(caller), (value): MultiplayerEvent => ({
            type: "people",
            people: value,
          }));
          const access = accessFor(caller);
          const devices = sessionStore.streamChanges.pipe(
            Stream.filter(() => store.isShared()),
            Stream.debounce("200 millis"),
            Stream.mapEffect(() => people),
          );
          const changes = Stream.fromSubscription(live).pipe(
            Stream.filter(
              (change) =>
                change.type !== "watch" || (syncWatches && change.memberId === caller.memberId),
            ),
            Stream.flatMap((change) => {
              // Who was invited also says which of them are members.
              if (change.type === "people") {
                return Stream.concat(Stream.fromEffect(people), Stream.fromEffect(access));
              }
              if (change.type === "thread") return Stream.succeed<MultiplayerEvent>(change);
              if (change.type === "access") return Stream.fromEffect(access);
              return Stream.fromEffect(watchEvent(caller.memberId, change.threadId));
            }),
          );
          return Stream.concat(
            Stream.concat(Stream.fromEffect(snapshot), Stream.fromEffect(access)),
            Stream.merge(changes, devices),
          );
        }),
      );

    const sessionsOf = (memberId: MemberId) =>
      Effect.map(auth.listSessions(), (sessions) =>
        sessions.filter((session) => session.subject === MultiplayerStore.memberSubject(memberId)),
      );

    const endPairingLinks = Effect.fn("Multiplayer.endPairingLinks")(function* (
      memberId: MemberId,
    ) {
      const subject = MultiplayerStore.memberSubject(memberId);
      yield* Effect.forEach(
        (yield* auth.listPairingLinks()).filter((link) => link.subject === subject),
        (link) => auth.revokePairingLink(link.id),
        { discard: true },
      );
    });

    /** An ordinary pairing link for one more device of this person, or for their first. */
    const pairingFor = Effect.fn("Multiplayer.pairingFor")(
      function* (memberId: MemberId, isOwnerAsking: boolean, keyId?: string) {
        yield* authorizeDeviceLink(sql, memberId, isOwnerAsking).pipe(
          Effect.mapError((error) =>
            fail(
              "required" in error && error.required === "email"
                ? "Confirm the email first. Then you can add devices."
                : "Join with your invited email or key.",
            ),
          ),
        );
        let issued;
        if (memberId === OWNER_MEMBER_ID) {
          issued = yield* auth.createPairingLink({
            ...(store.isShared() ? { subject: MultiplayerStore.memberSubject(memberId) } : {}),
            scopes: AuthStandardClientScopes,
            ttl: DEVICE_LINK_TTL,
          });
        } else {
          const member = store.member(memberId);
          if (member === undefined || member.removed) {
            return yield* fail("That person is not a member.");
          }
          const isNew = (yield* sessionsOf(memberId)).length === 0;
          // One link per newcomer, so a lost one is worth nothing once they have another.
          if (isNew) yield* endPairingLinks(memberId);
          issued = yield* auth.createPairingLink({
            subject: MultiplayerStore.memberSubject(memberId),
            scopes: MEMBER_SCOPES,
            label: member.name,
            ttl: isNew ? NEW_PERSON_LINK_TTL : DEVICE_LINK_TTL,
          });
        }
        yield* bindActiveGrantPairing(
          sql,
          memberId,
          issued.id,
          DateTime.formatIso(issued.expiresAt),
          keyId,
        ).pipe(
          Effect.tapError(() => auth.revokePairingLink(issued.id).pipe(Effect.ignore)),
          Effect.mapError(() => fail("Join with your invited email or key.")),
        );
        return issued;
      },
      Effect.mapError((error) => (error._tag === "MultiplayerError" ? error : fail(error.message))),
      Effect.map((issued) => ({
        token: issued.credential,
        expiresAt: DateTime.formatIso(issued.expiresAt),
      })),
    );

    const cutOff = Effect.fn("Multiplayer.cutOff")(function* (memberId: MemberId) {
      const subject = MultiplayerStore.memberSubject(memberId);
      yield* store.dropLinkCodes(memberId);
      yield* endPairingLinks(memberId);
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

    /** Stops one person's threads and terminals, as they could themselves. */
    const stopWork = Effect.fn("Multiplayer.stopWork")(function* (
      memberId: MemberId,
      cause = { id: "member-removed", reason: "This person was removed from the environment." },
    ) {
      const own = new Set<string>(store.threadsOf(memberId).map((thread) => thread.threadId));
      const quietly = Effect.catchCause((cause) =>
        Effect.logWarning("Could not stop part of someone's work.", { memberId, cause }),
      );
      yield* Effect.forEach(
        store.threadsOf(memberId),
        ({ threadId }) =>
          orchestrator
            .dispatch({
              type: "thread.stop",
              commandId: CommandId.make(`${cause.id}:${memberId}:${threadId}`),
              threadId,
              reason: cause.reason,
            })
            .pipe(quietly),
        { discard: true },
      );
      yield* Effect.forEach(
        (yield* terminals.listMetadata).filter(({ threadId }) => own.has(threadId)),
        ({ threadId, terminalId }) => terminals.close({ threadId, terminalId }).pipe(quietly),
        { discard: true },
      );
    });

    /** Deleting a sign-in's folder leaves what its CLI keeps elsewhere, such as in the macOS keychain. */
    const signOut = (all: ReadonlyArray<ProviderInstance>) =>
      Effect.forEach(
        all.filter((instance) => instance.auth !== undefined),
        ({ instanceId }) =>
          providerAuth
            .logout({ instanceId })
            .pipe(Effect.timeout("10 seconds"), Effect.ignoreCause),
        { concurrency: "unbounded", discard: true },
      );

    // Refused by the sign-in service, unlike out of touch with it, is out. Nothing is deleted, as the
    // list may only have had a mistake; the owner's Remove does that.
    const watchEmails = emailChecks.watch((memberId, at) =>
      stopWork(memberId, {
        id: `email-refused:${at}`,
        reason: "This person is no longer on the list of the sign-in service.",
      }).pipe(
        runAs(store.personOf(memberId)),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not stop someone's work.", { memberId, cause }),
        ),
      ),
    );
    if (store.isShared() && !hasOwnSignIn) yield* Effect.forkScoped(watchEmails);

    const remove = Effect.fn("Multiplayer.remove")(function* (memberId: MemberId) {
      const member = store.member(memberId);
      if (member === undefined || memberId === OWNER_MEMBER_ID) {
        return yield* fail("That person is not a member.");
      }
      const asThem = runAs(store.personOf(memberId));
      const signIns = yield* instances.listInstances.pipe(asThem);
      // First, so nothing new can start while the rest is stopped.
      yield* store.saveMember({ ...member, removed: true });
      const notRevoked = Effect.mapError(() =>
        fail(`Could not sign out ${member.name}'s devices. Remove them again.`),
      );
      yield* cutOff(memberId).pipe(notRevoked);
      yield* stopWork(memberId).pipe(asThem);
      yield* signOut(signIns).pipe(asThem);
      yield* accounts
        .remove(memberId)
        .pipe(
          Effect.mapError(() =>
            fail(`Could not delete ${member.name}'s sign-ins from this computer.`),
          ),
        );
      // A pairing link redeemed during the first pass has a session by now.
      yield* cutOff(memberId).pipe(notRevoked);
    });

    const manage = Effect.fn("Multiplayer.manage")(function* (
      action: Extract<
        MultiplayerAction,
        {
          type:
            | "name.set"
            | "instructions.set"
            | "purpose.set"
            | "email.require"
            | "member.add"
            | "member.invite"
            | "member.key.remove"
            | "member.remove";
        }
      >,
    ) {
      switch (action.type) {
        case "name.set":
          yield* store.saveMember({ id: OWNER_MEMBER_ID, name: action.name, removed: false });
          return {};
        case "instructions.set":
          yield* store.setInstructions(action.text.trim());
          return {};
        case "purpose.set":
          yield* store.setPurpose(action.text.trim());
          return {};
        case "email.require": {
          if (hasOwnSignIn) {
            return yield* fail(
              "The sign-in service of this commons already checks who someone is.",
            );
          }
          if (action.required && !canInvite)
            return yield* fail("This environment is not set up to check email addresses.");
          yield* emailChecks.setRequired(action.required);
          if (!action.required) return {};
          // They have not proved an email, so no link they made before may add a device either.
          yield* Effect.forEach(
            (yield* emailChecks.unconfirmed).filter(({ id }) => !isInvitedId(id)),
            ({ id }) => Effect.andThen(store.dropLinkCodes(id), endPairingLinks(id)),
            { discard: true },
          ).pipe(Effect.mapError(() => fail("Could not end every open device link.")));
          return {};
        }
        case "member.invite": {
          if (action.email && !canInvite)
            return yield* fail("This environment is not set up to check email addresses.");
          if (hasOwnSignIn && (!action.email || action.keys.length > 0)) {
            return yield* fail("People join this commons with their email address only.");
          }
          const id = MemberId.make("m" + NodeCrypto.randomBytes(16).toString("hex"));
          // The email alone lets them in there, so the plain join link is all they need.
          const token =
            action.link && !hasOwnSignIn
              ? (action.email ? "z3e_" : "z3i_") + NodeCrypto.randomBytes(32).toString("base64url")
              : undefined;
          const expiresAt = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const holder = action.email ? yield* emailHolder(sql, action.email) : undefined;
                if (holder !== undefined) {
                  const known = `${action.email} is already here as ${holder.name}.`;
                  return yield* fail(
                    holder.state === "pending" ? `${known} Use New link on them in People.` : known,
                  );
                }
                const expires = yield* addGrant(sql, id, action, token);
                yield* store.saveMember({ id, name: action.name, removed: false });
                return expires;
              }),
            )
            .pipe(
              Effect.mapError((error) =>
                error._tag === "MultiplayerError"
                  ? error
                  : fail("Provide an email, key or invite link."),
              ),
            );
          return token && expiresAt ? { token, expiresAt } : {};
        }
        case "member.add": {
          if (hasOwnSignIn) {
            return yield* fail("People join this commons with their email address only.");
          }
          const id = MemberId.make(`m${NodeCrypto.randomBytes(5).toString("hex")}`);
          yield* store.saveMember({ id, name: action.name, removed: false });
          return yield* pairingFor(id, true);
        }
        case "member.key.remove": {
          const removed = yield* sql
            .withTransaction(revokeKey(sql, action.memberId, action.keyId))
            .pipe(Effect.mapError(() => fail("Cannot remove the last required key.")));
          yield* store.peopleChanged;
          const links = yield* sql<{
            session_id: AuthSessionId;
          }>`SELECT session_id FROM shared_link_sessions WHERE member_id=${action.memberId} AND key_id=${action.keyId}`.pipe(
            Effect.orDie,
          );
          const results = yield* Effect.all(
            [
              ...removed.pairings.map((row) => auth.revokePairingLink(row.pairing_id)),
              ...[...removed.sessions, ...links].map((row) => auth.revokeSession(row.session_id)),
            ],
            { mode: "result" },
          );
          if (results.some((result) => result._tag === "Failure"))
            return yield* fail("Could not sign out every device.");
          return {};
        }
        case "member.remove":
          yield* remove(action.memberId);
          return {};
      }
    });

    /** Ends the sessions, follow links and pairing links of someone invited to threads. */
    const endSubject = Effect.fn("Multiplayer.endSubject")(function* (subject: string) {
      const follows = yield* followSessions(sql, subject).pipe(Effect.orDie);
      yield* Effect.forEach(
        (yield* auth.listPairingLinks()).filter((link) => link.subject === subject),
        (link) => auth.revokePairingLink(link.id),
        { discard: true },
      );
      yield* Effect.forEach(
        (yield* auth.listSessions()).filter(
          (session) => session.subject === subject || follows.has(session.sessionId),
        ),
        (session) => auth.revokeSession(session.sessionId),
        { discard: true },
      );
    });

    const share = Effect.fn("Multiplayer.share")(function* (
      action: Extract<
        MultiplayerAction,
        {
          type:
            | "thread.invite"
            | "thread.link.create"
            | "thread.access.link"
            | "thread.access.remove";
        }
      >,
    ) {
      const failed = Effect.mapError(() => fail("Could not change who can open this thread."));
      if (hasOwnSignIn && (action.type === "thread.invite" || action.type === "thread.link.create"))
        return yield* fail("Only people in this commons can open its threads.");
      switch (action.type) {
        case "thread.invite": {
          if (!canInvite) {
            return yield* fail("This environment is not set up to check email addresses.");
          }
          const added = yield* sql.withTransaction(invite(sql, action)).pipe(failed);
          if (added === undefined) return yield* fail("That thread is unavailable.");
          yield* store.accessChanged;
          return { token: added.token };
        }
        case "thread.link.create": {
          const { url } = yield* guestShares
            .createLink(action.threadId)
            .pipe(Effect.mapError((error) => fail(error.message)));
          yield* store.accessChanged;
          return { url };
        }
        case "thread.access.link": {
          const person = yield* inviteLink(sql, action.id).pipe(failed);
          if (person !== undefined) return person;
          const url = yield* guestShares.linkUrl(action.id);
          return url === undefined ? yield* fail("That link no longer works.") : { url };
        }
        case "thread.access.remove": {
          const removed = yield* sql.withTransaction(removeInvite(sql, action.id)).pipe(failed);
          if (removed === undefined) yield* guestShares.removeLink(action.id);
          // Open reads of this one thread end on this, also where others stay.
          yield* store.accessChanged;
          if (removed?.isLast) {
            yield* endSubject(removed.id).pipe(
              Effect.mapError(() => fail("Could not sign them out. Remove them again.")),
            );
          }
          return {};
        }
      }
    });

    const run: Multiplayer["Service"]["run"] = Effect.fn("Multiplayer.run")(
      function* (caller, action) {
        const me = caller.memberId;
        const sourceKey = Effect.gen(function* () {
          if (!caller.sessionId) return undefined;
          const [row] = yield* sql<{
            key_id: string | null;
          }>`SELECT key_id FROM shared_grant_sessions WHERE session_id=${caller.sessionId}`.pipe(
            Effect.orDie,
          );
          return row?.key_id ?? undefined;
        });
        if (isInvitedId(me)) {
          if (action.type === "thread.watch") {
            yield* store.changeWatch(me, action);
            return {};
          }
          if (action.type !== "link.begin" || action.access !== "read-only") {
            return yield* fail("You can only watch the threads you were invited to.");
          }
          const { code, expiresAt } = yield* beginFollowLink(
            sql,
            me,
            MultiplayerStore.hashLinkCode,
          ).pipe(Effect.mapError(() => fail("Could not make a link.")));
          return { token: code, expiresAt };
        }
        if (me !== OWNER_MEMBER_ID && store.member(me)?.removed !== false) {
          return yield* fail("You no longer have access to this environment.");
        }
        switch (action.type) {
          case "name.set":
          case "instructions.set":
          case "purpose.set":
          case "email.require":
          case "member.add":
          case "member.invite":
          case "member.key.remove":
          case "member.remove":
            if (!isManager(caller)) return yield* fail("Only the owner can do that.");
            if (!store.isShared()) return yield* fail("This environment is not a commons.");
            return yield* manage(action);
          case "thread.invite":
          case "thread.link.create":
          case "thread.access.link":
          case "thread.access.remove":
            if (!isManager(caller)) return yield* fail("Only the owner can do that.");
            return yield* share(action);
          case "device.revoke": {
            if (
              !store.isShared() ||
              !canEnrollDevices(caller) ||
              !caller.sessionId ||
              caller.sessionId === action.sessionId
            )
              return yield* fail("Choose another device signed in as you.");
            const sessions = yield* auth
              .listSessions()
              .pipe(Effect.mapError(() => fail("Could not list devices.")));
            const target = sessions.find((session) => session.sessionId === action.sessionId);
            if (
              !target ||
              target.client.deviceType === "bot" ||
              MultiplayerStore.memberOfSession(target) !== me
            )
              return yield* fail("Choose another device signed in as you.");
            yield* auth
              .revokeSession(target.sessionId)
              .pipe(Effect.mapError(() => fail("Could not sign out this device.")));
            yield* store.peopleChanged;
            return {};
          }
          case "link.revoke": {
            if (!canEnrollDevices(caller) || store.linkSession(action.sessionId)?.memberId !== me)
              return yield* fail("You can only revoke your own links from a trusted device.");
            yield* auth
              .revokeSession(action.sessionId)
              .pipe(Effect.mapError(() => fail("Could not revoke this link.")));
            yield* store.peopleChanged;
            return {};
          }
          case "app.disconnect": {
            if (!isManager(caller)) return yield* fail("Only the owner can do that.");
            if (store.appSession(action.sessionId) === undefined)
              return yield* fail("That app is not connected.");
            yield* auth
              .revokeSession(action.sessionId)
              .pipe(Effect.mapError(() => fail("Could not disconnect this app.")));
            yield* store.peopleChanged;
            return {};
          }
          case "device.link": {
            const memberId = action.memberId ?? me;
            // The owner's own link is as good as the owner, so it takes a device that may share.
            if (!canEnrollDevices(caller))
              return yield* fail("This device cannot enroll other devices.");
            if (memberId !== me && !isManager(caller)) {
              return yield* fail("You can only link your own devices.");
            }
            // Each device signs in for itself, so all it needs is the join link.
            if (hasOwnSignIn) return { token: "z3m_auto" };
            const enrollment = store.isShared()
              ? yield* enrollmentLink(sql, memberId, isManager(caller)).pipe(
                  Effect.mapError(() => fail("Could not issue an invitation.")),
                )
              : undefined;
            return (
              enrollment ??
              (yield* pairingFor(
                memberId,
                me === OWNER_MEMBER_ID,
                me === memberId ? yield* sourceKey : undefined,
              ))
            );
          }
          case "link.begin": {
            if (!store.isShared()) return yield* fail("This environment is not a commons.");
            if (!(yield* store.hasCurrentSignIn(me))) {
              return yield* fail("Sign in to this commons first. A link needs that to work.");
            }
            if (action.enrollDevices && !canEnrollDevices(caller))
              return yield* fail("This device cannot enroll other devices.");
            const email = yield* emailChecks.standing(me);
            if (email !== undefined && email.state !== "confirmed")
              return yield* fail("Confirm the email first. Then you can link a computer.");
            // A link is one more way to use what this session may do. Non-owners never hold
            // settings:write, and environment-settings tools enforce owner-only separately.
            const requiredScopes =
              me === OWNER_MEMBER_ID
                ? mcpClientScopes(action.access)
                : mcpClientScopes(action.access).filter(
                    (scope) => scope !== AuthSettingsWriteScope,
                  );
            if (!requiredScopes.every((scope) => caller.scopes.includes(scope))) {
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
            const keyId = yield* sourceKey;
            yield* store.bindLinkCode(
              MultiplayerStore.hashLinkCode(issued.credential),
              {
                memberId: me,
                ...(keyId ? { keyId } : {}),
                enrollDevices: action.enrollDevices === true && !hasOwnSignIn,
                environmentId: action.environmentId,
                label: action.label,
                access: action.access,
              },
              LINK_CODE_TTL,
            );
            return { token: issued.credential, expiresAt: DateTime.formatIso(issued.expiresAt) };
          }
          case "thread.watch":
            yield* store.changeWatch(me, action);
            return {};
          case "thread.join": {
            if (!store.isShared()) return { threadId: action.threadId };
            const threadId = yield* joins
              .join(action.threadId, me, { createdBy: "user", creationSource: "web" })
              .pipe(Effect.mapError(({ detail }) => fail(detail)));
            return { threadId };
          }
        }
      },
    );

    return Multiplayer.of({ people: peopleFor, events, run });
  }),
);
