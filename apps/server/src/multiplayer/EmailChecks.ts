/**
 * Keeps a commons to people whose email its own sign-in service lists, once its owner asks for
 * that. `layer` puts one check in front of `EnvironmentAuth` and `SessionStore`, so no route asks
 * for itself, and `watch` asks the service about everyone again.
 */
import {
  MEMBER_CONFIRM_PATH,
  MemberId,
  MultiplayerError,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import {
  EMAIL_CHECK_PATH,
  EmailCheckAnswer,
  EmailCheckInvalid,
  EmailCheckRequest,
} from "@t3tools/shared/emailAttestation";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import {
  EMAIL_CHECK_LIFETIME_MS,
  type EmailIdentity,
  type EmailStanding,
  isTaken,
  joinedPeople,
  readCheck,
  recordEmail,
  standingOf,
} from "./emailRule.ts";
import { AdmissionDenied } from "./grants.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { emailAttestersOf } from "./signInService.ts";
import { invitedId, isInvited, isInvitedId, isPersonSubject } from "./threadInvites.ts";

const CHECK_EVERY_MS = 3_600_000;
const LOOK_EVERY = Duration.minutes(5);

const decodeAnswer = Schema.decodeUnknownEffect(
  Schema.Union([EmailCheckAnswer, EmailCheckInvalid]),
);
const fail = (detail: string) => new MultiplayerError({ detail });

export class EmailChecks extends Context.Service<
  EmailChecks,
  {
    /** Undefined while nobody has to have an email. The owner never has to. */
    readonly standing: (
      id: MemberId,
    ) => Effect.Effect<{ readonly state: EmailStanding; readonly until: number } | undefined>;
    /** Everyone who joined and is not confirmed. While the rule is off, whom it would affect. */
    readonly unconfirmed: Effect.Effect<
      ReadonlyArray<{
        readonly id: MemberId;
        readonly name: string;
        readonly state: Exclude<EmailStanding, "confirmed">;
        readonly until: number;
      }>
    >;
    readonly setRequired: (required: boolean) => Effect.Effect<void, MultiplayerError>;
    /** Someone who is already in proved an email. */
    readonly confirm: (
      id: MemberId,
      identity: EmailIdentity,
    ) => Effect.Effect<void, AdmissionDenied>;
    /**
     * Asks about everyone again and again, and runs `stop` for a member whose service refused
     * them, also after a restart. `at` tells one refusal from the next.
     */
    readonly watch: (
      stop: (id: MemberId, at: number) => Effect.Effect<void>,
    ) => Effect.Effect<never>;
  }
>()("t3/multiplayer/EmailChecks") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* MultiplayerStore.MultiplayerStore;
  const http = yield* HttpClient.HttpClient;
  const scope = yield* Effect.scope;
  // Without one, nobody can turn the rule on, which is also how it stays off where the service that
  // the owner chose signs people in. Wrong settings stop the server in `Enrollment`.
  const attesters = yield* emailAttestersOf(store).pipe(Effect.orElseSucceed(() => []));
  const issuer = attesters[0]?.issuer;
  if (store.emailIssuer() !== undefined && store.emailIssuer() !== issuer) {
    yield* Effect.logWarning(
      issuer === undefined
        ? "This commons requires a confirmed email and has no sign-in service, so everyone but its owner loses access within three days."
        : "This commons has another sign-in service now, so everyone has to confirm their email again within three days.",
    );
    if (issuer !== undefined) {
      // Whoever the service before kept in gets the whole time to confirm, also after an outage.
      const now = yield* Clock.currentTimeMillis;
      yield* sql`UPDATE shared_email_checks SET until = ${now + EMAIL_CHECK_LIFETIME_MS}
        WHERE refused_at IS NULL AND (until > ${now} OR token IS NOT NULL)`;
      yield* store.setEmailIssuer(issuer);
    }
  }

  /** Whose standing changed. Undefined for everyone's. */
  const changes = yield* PubSub.unbounded<string | undefined>();
  const refusals = yield* PubSub.unbounded<{ readonly id: MemberId; readonly at: number }>();
  const changed = (principal: string | undefined) =>
    Effect.andThen(PubSub.publish(changes, principal), store.peopleChanged);

  const ask = Effect.fn("EmailChecks.ask")(
    function* (service: string, token: string) {
      const request = yield* HttpClientRequest.post(service + EMAIL_CHECK_PATH).pipe(
        HttpClientRequest.schemaBodyJson(EmailCheckRequest)({ token }),
      );
      const response = yield* http.execute(request);
      const answer = yield* Effect.flatMap(response.json, decodeAnswer);
      if ("error" in answer) return response.status === 401 ? "unknown" : "outage";
      return response.status !== 200 ? "outage" : answer.listed ? "listed" : "refused";
    },
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.timeout("10 seconds"),
    // Whatever is no clear answer is an outage, which ends nobody's access by itself.
    Effect.catchCause((cause) =>
      Effect.as(Effect.logDebug("The sign-in service did not answer.", { cause }), "outage"),
    ),
  );

  const check = Effect.fn("EmailChecks.check")(function* (row: {
    readonly principal: string;
    readonly token: string;
    readonly until: number;
    readonly refused_at: number | null;
  }) {
    if (issuer === undefined) return;
    const now = yield* Clock.currentTimeMillis;
    const answer = yield* ask(issuer, row.token);
    // The owner may have turned the rule off while the service answered.
    if (store.emailIssuer() === undefined) return;
    // Only while it is the same token: someone may have confirmed anew in the meantime.
    const own = sql`WHERE principal = ${row.principal} AND token = ${row.token}`;
    if (answer === "listed") {
      yield* sql`UPDATE shared_email_checks
        SET until = ${now + EMAIL_CHECK_LIFETIME_MS}, refused_at = NULL, checked_at = ${now} ${own}`;
      if (row.refused_at !== null || row.until <= now) yield* changed(row.principal);
    } else if (answer === "refused") {
      const refused = yield* sql`UPDATE shared_email_checks
        SET refused_at = COALESCE(refused_at, ${now}), checked_at = ${now} ${own} RETURNING 1`;
      if (row.refused_at !== null || refused.length === 0) return;
      yield* changed(row.principal);
      if (!isInvitedId(row.principal)) {
        yield* PubSub.publish(refusals, { id: memberIdOf(row.principal), at: now });
      }
    } else if (answer === "unknown") {
      // The service has another key now, which is no reason to end anyone's access at once.
      yield* sql`UPDATE shared_email_checks
        SET token = NULL, until = ${now + EMAIL_CHECK_LIFETIME_MS} ${own}`;
      yield* changed(row.principal);
    }
    // After an outage it is asked again the next time around, not an hour later.
  });

  const pass = Effect.gen(function* () {
    if (issuer === undefined || store.emailIssuer() === undefined) return;
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<Parameters<typeof check>[0]>`
      SELECT principal, token, until, refused_at FROM shared_email_checks
      WHERE token IS NOT NULL AND issuer = ${issuer} AND checked_at <= ${now - CHECK_EVERY_MS}`;
    yield* Effect.forEach(rows, check, { concurrency: 4, discard: true });
  }).pipe(
    Effect.catchCause((cause) => Effect.logError("Could not check emails again.", { cause })),
    Effect.withSpan("EmailChecks.pass"),
  );
  // Before the first request, so that nobody finds the door shut after the server was off for days.
  const lapsed = yield* sql`SELECT 1 FROM shared_email_checks
    WHERE token IS NOT NULL AND until <= ${yield* Clock.currentTimeMillis} LIMIT 1`;
  yield* lapsed.length > 0 ? Effect.timeoutOption(pass, "10 seconds") : Effect.forkIn(pass, scope);

  const standing: EmailChecks["Service"]["standing"] = Effect.fn("EmailChecks.standing")(function* (
    id,
  ) {
    const required = store.emailIssuer();
    if (required === undefined || id === OWNER_MEMBER_ID) return undefined;
    const row = yield* readCheck(sql, principalOfPerson(id));
    return {
      state: standingOf(row, required, yield* Clock.currentTimeMillis),
      until: row?.until ?? 0,
    };
  }, Effect.orDie);

  const setRequired: EmailChecks["Service"]["setRequired"] = Effect.fn("EmailChecks.setRequired")(
    function* (required) {
      if (!required) {
        yield* store.setEmailIssuer(undefined);
        yield* sql`UPDATE shared_email_checks SET refused_at = NULL`.pipe(Effect.orDie);
        return yield* changed(undefined);
      }
      if (store.emailIssuer() !== undefined) return;
      if (issuer === undefined) {
        return yield* fail("This environment is not set up to check email addresses.");
      }
      // A service from before these checks would have everyone sign in again every few days.
      if ((yield* ask(issuer, "none")) !== "unknown") {
        return yield* fail(
          "The sign-in service of this commons did not answer, or is too old to check people again. Try again later, or update it.",
        );
      }
      const until = (yield* Clock.currentTimeMillis) + EMAIL_CHECK_LIFETIME_MS;
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            for (const { principal } of yield* joinedPeople(sql)) {
              yield* sql`INSERT INTO shared_email_checks (principal, until)
                VALUES (${principal}, ${until})
                ON CONFLICT (principal) DO UPDATE
                SET until = excluded.until, checked_at = 0, refused_at = NULL`;
            }
            yield* store.setEmailIssuer(issuer);
          }),
        )
        .pipe(Effect.orDie);
      yield* changed(undefined);
      yield* Effect.forkIn(pass, scope);
    },
  );

  const service = EmailChecks.of({
    standing,
    unconfirmed: Effect.gen(function* () {
      const required = store.emailIssuer();
      const now = yield* Clock.currentTimeMillis;
      return (yield* joinedPeople(sql)).flatMap(({ name, ...row }) => {
        const state =
          required === undefined
            ? row.token !== null && row.issuer === issuer
              ? "confirmed"
              : "due"
            : standingOf(row, required, now);
        return state === "confirmed"
          ? []
          : [{ id: memberIdOf(row.principal), name, state, until: row.until }];
      });
    }).pipe(Effect.orDie),
    setRequired,
    confirm: Effect.fn("EmailChecks.confirm")(function* (id, identity) {
      const principal = principalOfPerson(id);
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            // Whoever they were known as before, they stay.
            const known = isInvitedId(id)
              ? yield* sql<Known>`SELECT email, verified_issuer AS issuer, verified_sub AS sub
                  FROM shared_thread_people WHERE person_id = ${id.slice(invitedId("").length)}`
              : yield* sql<Known>`SELECT COALESCE(require_email, verified_email) AS email,
                  verified_email_issuer AS issuer, verified_email_sub AS sub
                  FROM shared_grants WHERE member_id = ${id}`;
            const isHere = isInvitedId(id)
              ? yield* isInvited(sql, id)
              : store.member(id)?.removed === false;
            const row = yield* readCheck(sql, principal);
            // Another service than before is one the owner moved to, and it has ids of its own.
            const isSame = [...known, ...(row === undefined ? [] : [row])].every(
              (before) =>
                (before.email ?? identity.email) === identity.email &&
                (before.issuer !== identity.iss || before.sub === identity.sub),
            );
            if (
              !isHere ||
              !isSame ||
              (!isInvitedId(id) && (yield* isTaken(sql, identity.email, id)))
            )
              return yield* new AdmissionDenied();
            yield* isInvitedId(id)
              ? sql`UPDATE shared_thread_people SET verified_issuer = ${identity.iss},
                  verified_sub = ${identity.sub} WHERE person_id = ${id.slice(invitedId("").length)}`
              : sql`UPDATE shared_grants SET verified_email = ${identity.email},
                  verified_email_issuer = ${identity.iss}, verified_email_sub = ${identity.sub}
                  WHERE member_id = ${id}`;
            yield* recordEmail(sql, principal, identity);
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* changed(principal);
    }),
    watch: Effect.fn("EmailChecks.watch")(function* (stop) {
      const live = yield* PubSub.subscribe(refusals);
      if (store.emailIssuer() !== undefined) {
        const refused = yield* sql<{ principal: string; refused_at: number }>`
              SELECT principal, refused_at FROM shared_email_checks
              WHERE refused_at IS NOT NULL AND principal LIKE 'member:%'`.pipe(Effect.orDie);
        for (const row of refused) yield* stop(memberIdOf(row.principal), row.refused_at);
      }
      yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sleep(LOOK_EVERY), pass)));
      return yield* Effect.forever(Effect.flatMap(PubSub.take(live), ({ id, at }) => stop(id, at)));
    }, Effect.scoped),
  });

  /** Whose session it is. Null for the owner's and an app's, undefined for one of nobody known. */
  const personOf = Effect.fn("EmailChecks.personOf")(
    function* (sessionId: string) {
      const [row] = yield* sql<{
        subject: string;
        member_id: string | null;
        person_id: string | null;
        app: string | null;
      }>`SELECT s.subject, l.member_id, f.person_id, a.name AS app FROM auth_sessions s
        LEFT JOIN shared_link_sessions l ON l.session_id = s.session_id
        LEFT JOIN shared_thread_follow_sessions f ON f.session_id = s.session_id
        LEFT JOIN shared_app_sessions a ON a.session_id = s.session_id
        WHERE s.session_id = ${sessionId}`;
      if (row === undefined) return undefined;
      if (isPersonSubject(row.subject)) return memberIdOf(row.subject);
      if (row.subject !== EnvironmentAuth.MCP_CLIENT_SUBJECT || row.app !== null) return null;
      if (row.person_id !== null) return invitedId(row.person_id);
      return row.member_id === null ? undefined : MemberId.make(row.member_id);
    },
    Effect.tapError((cause) => Effect.logError("Could not read whose session this is.", { cause })),
    Effect.orElseSucceed(() => undefined),
  );

  /** How long this session may go on by what is known now. */
  const openUntil = Effect.fn("EmailChecks.openUntil")(function* (sessionId: string) {
    if (store.emailIssuer() === undefined) return Infinity;
    const id = yield* personOf(sessionId);
    if (id === undefined) return 0;
    const own = id === null ? undefined : yield* service.standing(id);
    if (own === undefined) return Infinity;
    return own.state === "confirmed" || own.state === "due" ? own.until : 0;
  });

  /** Completes when the session's person has to confirm their email first. */
  const awaitHold = Effect.fnUntraced(function* (sessionId: string) {
    const live = yield* PubSub.subscribe(changes);
    while (true) {
      const left = (yield* openUntil(sessionId)) - (yield* Clock.currentTimeMillis);
      if (left <= 0) return;
      const next = PubSub.take(live);
      yield* left === Infinity ? next : Effect.timeoutOption(next, Duration.millis(left));
    }
  }, Effect.scoped);

  return { service, openUntil, awaitHold };
});

interface Known {
  readonly email: string | null;
  readonly issuer: string | null;
  readonly sub: string | null;
}

/** `member:<id>` for a member. The id of someone invited to threads is one already. */
const principalOfPerson = (id: MemberId) =>
  isInvitedId(id) ? id : MultiplayerStore.memberSubject(id);
const memberIdOf = (principal: string) =>
  MemberId.make(isInvitedId(principal) ? principal : principal.slice("member:".length));

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;
    const { service, openUntil, awaitHold } = yield* make;
    const isOpen = Effect.fnUntraced(function* (sessionId: string) {
      return (yield* openUntil(sessionId)) > (yield* Clock.currentTimeMillis);
    });
    const requireOpen = (sessionId: string) =>
      Effect.flatMap(isOpen(sessionId), (open) =>
        open
          ? Effect.void
          : Effect.fail(
              new EnvironmentAuth.ServerAuthInvalidCredentialError({
                diagnostic: "This person has to confirm their email first.",
                credentialFailureReason: "email_confirmation_required",
              }),
            ),
      );
    return Context.make(EmailChecks, service).pipe(
      Context.add(
        EnvironmentAuth.EnvironmentAuth,
        EnvironmentAuth.EnvironmentAuth.of({
          ...auth,
          getSessionState: Effect.fn("EmailChecks.getSessionState")(function* (request) {
            const state = yield* auth.getSessionState(request);
            return state.sessionId === undefined || (yield* isOpen(state.sessionId))
              ? state
              : { ...state, emailConfirmationRequired: true };
          }),
          authenticateHttpRequest: Effect.fn("EmailChecks.authenticateHttpRequest")(
            function* (request) {
              const session = yield* auth.authenticateHttpRequest(request);
              if (request.url.split("?", 1)[0] !== MEMBER_CONFIRM_PATH)
                yield* requireOpen(session.sessionId);
              return session;
            },
          ),
          authenticateWebSocketUpgrade: Effect.fn("EmailChecks.authenticateWebSocketUpgrade")(
            function* (...input) {
              const session = yield* auth.authenticateWebSocketUpgrade(...input);
              yield* requireOpen(session.sessionId);
              return session;
            },
          ),
          authenticateMcpClient: Effect.fn("EmailChecks.authenticateMcpClient")(
            function* (request, beforeRenewal) {
              return yield* auth.authenticateMcpClient(request, (sessionId) =>
                Effect.andThen(
                  requireOpen(sessionId),
                  beforeRenewal === undefined ? Effect.void : beforeRenewal(sessionId),
                ),
              );
            },
          ),
        }),
      ),
      // Whatever outlives its request ends on this.
      Context.add(
        SessionStore.SessionStore,
        SessionStore.SessionStore.of({
          ...sessions,
          awaitInvalidation: Effect.fnUntraced(function* (sessionId, proofKeyThumbprint) {
            yield* Effect.raceFirst(
              sessions.awaitInvalidation(sessionId, proofKeyThumbprint),
              awaitHold(sessionId),
            );
          }),
        }),
      ),
    );
  }),
);
