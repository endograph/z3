import { expect, it } from "@effect/vitest";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  MEMBER_CONFIRM_PATH,
  MemberId,
  NormalizedEmail,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { attest, layerCommonsDatabase, layerWith } from "./commons.testkit.ts";
import * as Enrollment from "./Enrollment.ts";
import * as Multiplayer from "./Multiplayer.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { issuer, signInBuildValues, spare, stranger } from "./signInService.testkit.ts";

const owner = {
  memberId: OWNER_MEMBER_ID,
  scopes: ["access:write", "orchestration:read"] as const,
};
const address = Schema.decodeSync(NormalizedEmail);
const sam = address("sam@example.com");
const maya = address("maya@example.com");
const proof = { thumbprint: "device", consume: Effect.void };

/** The sign-in service of this commons. A token is the address it was made for. */
const makeService = (databaseLayer = layerCommonsDatabase) => {
  const listed = new Set<string>([sam, maya]);
  const service = {
    listed,
    isDown: false,
    knowsTokens: true,
    beforeAnswer: Effect.void as Effect.Effect<void>,
  };
  const layerHttp = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.map(
        Effect.suspend(() => service.beforeAnswer),
        () => {
          expect(request.url).toBe(`${issuer}/check`);
          const body = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();
          const { token } = JSON.parse(new TextDecoder().decode(body)) as { token: string };
          return HttpClientResponse.fromWeb(
            request,
            service.isDown
              ? // Whatever stands in front of the service may answer in its place.
                Response.json({ listed: false }, { status: 403 })
              : service.knowsTokens && token.includes("@")
                ? Response.json({ listed: listed.has(token) })
                : Response.json({ error: "invalid_token" }, { status: 401 }),
          );
        },
      ),
    ),
  );
  return {
    service,
    layer: layerWith(
      databaseLayer,
      { T3CODE_EMAIL_ATTESTER_URL: "", T3CODE_EMAIL_ATTESTER_PUBLIC_KEY: "", ...signInBuildValues },
      layerHttp,
    ),
  };
};

const prove = Effect.fnUntraced(function* (email: string, signer?: typeof spare) {
  const { challengeToken, ...challenge } = yield* (yield* Enrollment.Enrollment).challenge();
  const emailJwt = yield* attest(challenge, email, proof.thumbprint, signer, undefined, email);
  return { challengeToken, emailJwt };
});

/** A browser that used a pairing link, and what it may ask for. */
const pair = Effect.fnUntraced(function* (credential: string) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const browser = yield* auth.createBrowserSession(
    credential,
    { deviceType: "desktop" },
    undefined,
    proof,
  );
  const { sessionCookieName } = yield* auth.getDescriptor();
  const request = (path: string) =>
    HttpServerRequest.fromWeb(
      new Request(`https://box.example.com${path}`, {
        headers: { cookie: `${sessionCookieName}=${browser.sessionToken}` },
      }),
    );
  const { sessionId } = yield* auth.getSessionState(request("/api/auth/session"));
  const ask = auth.authenticateHttpRequest(request("/api/anything"));
  return {
    sessionId: AuthSessionId.make(sessionId!),
    ask,
    refusal: Effect.map(Effect.flip(ask), (error) =>
      "credentialFailureReason" in error ? error.credentialFailureReason : undefined,
    ),
    confirm: Effect.fnUntraced(function* (email: string, signer?: typeof spare) {
      const session = yield* auth.authenticateHttpRequest(request(MEMBER_CONFIRM_PATH));
      const id = MultiplayerStore.memberOfSession(session);
      yield* (yield* Enrollment.Enrollment).confirm(
        yield* prove(email, signer),
        id,
        proof.thumbprint,
      );
    }),
  };
});

const invite = Effect.fnUntraced(function* (name: string, email: typeof sam | null) {
  const { token } = yield* (yield* Multiplayer.Multiplayer).run(owner, {
    type: "member.invite",
    name,
    email,
    keys: [],
    link: email === null,
  });
  return token;
});
const join = Effect.fnUntraced(function* (token: string | undefined, email?: string) {
  const enrollment = yield* Enrollment.Enrollment;
  const proved =
    email === undefined
      ? { challengeToken: (yield* enrollment.challenge()).challengeToken }
      : yield* prove(email);
  const { memberId, pairingCredential } = yield* enrollment.enroll(
    { ...proved, ...(token === undefined ? {} : { inviteToken: token }) },
    proof,
  );
  return { id: memberId, ...(yield* pair(pairingCredential)) };
});
const require = Effect.fnUntraced(function* (required: boolean) {
  yield* (yield* Multiplayer.Multiplayer).run(owner, { type: "email.require", required });
});
const rule = Effect.gen(function* () {
  return (yield* (yield* Multiplayer.Multiplayer).people(owner)).emailRule;
});
const until = <E, R>(awaited: Effect.Effect<boolean, E, R>) =>
  Effect.repeat(Effect.andThen(Effect.yieldNow, awaited), { until: (done) => done, times: 500 });

it.effect("asks people who joined without an email for one, and lets nobody else in without", () =>
  Effect.gen(function* () {
    const multiplayer = yield* Multiplayer.Multiplayer;
    const known = yield* join(yield* invite("Sam", sam), sam);
    const unknown = yield* join(yield* invite("Maya", null));
    const early = yield* invite("Late", null);
    // The owner sees whom it affects before turning it on.
    expect(yield* rule).toEqual({
      required: false,
      unconfirmed: [{ id: unknown.id, name: "Maya", state: "due" }],
    });

    yield* require(true);
    for (const { ask } of [known, unknown]) yield* ask;
    expect(yield* rule).toEqual({
      required: true,
      unconfirmed: [
        { id: unknown.id, name: "Maya", state: "due", until: "1970-01-04T00:00:00.000Z" },
      ],
    });
    const asMaya = { memberId: unknown.id, scopes: Multiplayer.MEMBER_SCOPES };
    expect((yield* multiplayer.people(asMaya)).emailRule).toEqual({
      required: true,
      confirmBy: "1970-01-04T00:00:00.000Z",
    });

    // Someone may have lost their only device, and only the owner can give them another. It is
    // the same person, with as long to confirm an email.
    const byOwner = yield* multiplayer.run(
      { memberId: OWNER_MEMBER_ID, scopes: AuthStandardClientScopes },
      { type: "device.link", memberId: unknown.id },
    );
    yield* (yield* pair(byOwner.token!)).ask;

    // Every way in wants an email now, but for a device of someone who has one.
    expect(yield* Effect.flip(join(early))).toMatchObject({ required: "email" });
    const device = (memberId: MemberId) =>
      multiplayer.run({ memberId, scopes: Multiplayer.MEMBER_SCOPES }, { type: "device.link" });
    yield* (yield* pair((yield* device(known.id)).token!)).ask;
    yield* Effect.flip(device(unknown.id));
    const added = yield* multiplayer.run(owner, { type: "member.add", name: "Older app" });
    const held = yield* pair(added.token!);
    expect(yield* held.refusal).toBe("email_confirmation_required");

    // Whoever has no email here yet proves one that nobody else has.
    yield* Effect.flip(held.confirm(sam));
    yield* Effect.flip(held.confirm("new@example.com", stranger));
    expect(yield* held.refusal).toBe("email_confirmation_required");
    yield* unknown.confirm(maya, spare);
    yield* device(unknown.id);
    expect((yield* rule)?.unconfirmed).toMatchObject([{ name: "Older app", state: "held" }]);
    // Whoever has one keeps it, and signs in with it from now on.
    yield* Effect.flip(unknown.confirm("new@example.com"));
    expect((yield* join(undefined, maya)).id).toBe(unknown.id);

    // Someone an older app added has no grant, but their email is theirs all the same.
    const late = address("late@example.com");
    yield* held.confirm(late);
    expect(yield* Effect.flip(invite("Late", late))).toMatchObject({
      detail: "late@example.com is already here as Older app.",
    });
    // Without one they cannot sign in with it on a new device, so the owner gives them a link.
    yield* (yield* SqlClient.SqlClient)`UPDATE shared_email_checks SET until = 0`;
    const linkFor = (memberId: MemberId) =>
      multiplayer.run(
        { memberId: OWNER_MEMBER_ID, scopes: AuthStandardClientScopes },
        { type: "device.link", memberId },
      );
    yield* Effect.flip(linkFor(unknown.id));
    const replacement = yield* pair(
      (yield* linkFor(
        MultiplayerStore.memberOfSession(
          (yield* (yield* EnvironmentAuth.EnvironmentAuth).listSessions()).find(
            (session) => session.sessionId === held.sessionId,
          )!,
        ),
      )).token!,
    );
    expect(yield* replacement.refusal).toBe("email_confirmation_required");
    yield* replacement.confirm(late);
    yield* replacement.ask;
  }).pipe(Effect.scoped, Effect.provide(makeService().layer)),
);

it.effect("ends access only for an address that left the list, and at once", () => {
  const { service, layer } = makeService();
  return Effect.gen(function* () {
    const store = yield* MultiplayerStore.MultiplayerStore;
    const sessions = yield* SessionStore.SessionStore;
    const first = yield* join(yield* invite("Sam", sam), sam);
    const second = yield* join(yield* invite("Maya", maya), maya);
    yield* require(true);
    const stream = yield* Effect.forkScoped(sessions.awaitInvalidation(first.sessionId));
    const other = yield* Effect.forkScoped(sessions.awaitInvalidation(second.sessionId));
    yield* TestClock.adjust("2 hours");
    yield* first.ask;

    service.listed.delete(sam);
    yield* TestClock.adjust("65 minutes");
    yield* Fiber.join(stream);
    expect(yield* first.refusal).toBe("email_confirmation_required");
    // Their agents and scheduled work do no more either, unlike below.
    expect(yield* store.isActive(first.id)).toBe(false);
    expect((yield* rule)?.unconfirmed).toEqual([{ id: first.id, name: "Sam", state: "refused" }]);
    yield* second.ask;
    expect(other.pollUnsafe()).toBeUndefined();

    // An answer that comes after the owner turned the rule off ends nothing any more.
    service.listed.delete(maya);
    const context = yield* Effect.context<Multiplayer.Multiplayer>();
    service.beforeAnswer = Effect.orDie(Effect.provideContext(require(false), context));
    yield* TestClock.adjust("65 minutes");
    yield* until(Effect.map(rule, (now) => now?.required === false));
    service.beforeAnswer = Effect.void;
    yield* second.ask;
    expect(yield* store.isActive(second.id)).toBe(true);
    service.listed.add(maya);
    yield* require(true);
    yield* TestClock.adjust("65 minutes");
    yield* until(Effect.map(store.isActive(first.id), (active) => !active));

    // Back on the list, they are back here.
    service.listed.add(sam);
    yield* TestClock.adjust("65 minutes");
    yield* until(Effect.isSuccess(first.ask));
    expect(yield* store.isActive(first.id)).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(layer));
});

it.effect("outlives an outage of the sign-in service for 72 hours, and the owner any", () => {
  const { service, layer } = makeService();
  return Effect.gen(function* () {
    const multiplayer = yield* Multiplayer.Multiplayer;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const sql = yield* SqlClient.SqlClient;
    const token = yield* invite("Sam", sam);
    service.isDown = true;
    // A service that cannot check people again would shut everyone out every few days.
    yield* Effect.flip(require(true));
    service.isDown = false;
    const person = yield* join(token, sam);
    const { token: ownerLink } = yield* multiplayer.run(
      { memberId: OWNER_MEMBER_ID, scopes: AuthStandardClientScopes },
      { type: "device.link" },
    );
    const ownerDevice = yield* pair(ownerLink!);
    yield* require(true);
    yield* TestClock.adjust("1 hour");

    service.isDown = true;
    yield* TestClock.adjust("71 hours");
    yield* person.ask;
    yield* TestClock.adjust("2 hours");
    expect(yield* person.refusal).toBe("email_confirmation_required");
    yield* ownerDevice.ask;
    // Nobody said that they left, so what they started goes on.
    expect(yield* store.isActive(person.id)).toBe(true);
    expect((yield* rule)?.unconfirmed).toMatchObject([{ state: "held" }]);

    service.isDown = false;
    yield* TestClock.adjust("65 minutes");
    yield* until(Effect.isSuccess(person.ask));

    // With another key, the service knows no token any more. That is no refusal either.
    service.knowsTokens = false;
    yield* TestClock.adjust("65 minutes");
    yield* until(Effect.map(rule, (now) => now?.unconfirmed?.[0]?.state === "due"));
    yield* person.ask;
    // They get the whole time for it. What they started stops with it, as nobody asks again.
    const now = yield* Clock.currentTimeMillis;
    const [row] = yield* sql<{ until: number }>`SELECT until FROM shared_email_checks`;
    expect(row!.until).toBeGreaterThan(now + 71 * 3_600_000);
    expect(yield* store.isActive(person.id)).toBe(true);
    yield* sql`UPDATE shared_email_checks SET until = ${now}`;
    expect(yield* person.refusal).toBe("email_confirmation_required");
    expect(yield* store.isActive(person.id)).toBe(false);
    service.knowsTokens = true;
    yield* person.confirm(sam);
    expect((yield* rule)?.unconfirmed).toEqual([]);

    // Without the rule, everything is as before.
    yield* require(false);
    yield* sql`UPDATE shared_email_checks SET until = 0`;
    yield* person.ask;
  }).pipe(Effect.scoped, Effect.provide(layer));
});

it.effect("gives everyone the whole time again when the owner moves to another service", () => {
  const before = "https://before.example.com";
  // Sam had an hour left after an outage, and the service before had refused Maya.
  const layerMoved = Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE shared_environment SET email_issuer = ${before}`;
      for (const [id, email, refusedAt] of [
        ["sam", sam, null],
        ["maya", maya, 1],
      ] as const) {
        yield* sql`INSERT INTO shared_members (id, name) VALUES (${id}, ${id})`;
        yield* sql`INSERT INTO shared_grants (grant_id, member_id, state, require_key, require_email,
            verified_email, verified_email_issuer, verified_email_sub, created_at)
          VALUES (${id}, ${id}, 'active', 0, ${email}, ${email}, ${before}, '7', '1970-01-01')`;
        yield* sql`INSERT INTO shared_email_checks (principal, email, issuer, sub, token, until, refused_at)
          VALUES (${`member:${id}`}, ${email}, ${before}, '7', ${email}, 3600000, ${refusedAt})`;
      }
    }).pipe(Effect.orDie),
  ).pipe(Layer.provideMerge(layerCommonsDatabase));
  return Effect.gen(function* () {
    const store = yield* MultiplayerStore.MultiplayerStore;
    expect(yield* rule).toEqual({
      required: true,
      unconfirmed: [
        { id: "sam", name: "sam", state: "due", until: "1970-01-04T00:00:00.000Z" },
        { id: "maya", name: "maya", state: "refused" },
      ],
    });
    yield* TestClock.adjust("2 hours");
    expect(yield* store.isActive(MemberId.make("sam"))).toBe(true);
    // Also on a new device, they are who they were.
    const person = yield* join(undefined, sam);
    expect(person.id).toBe("sam");
    yield* person.ask;
    expect((yield* rule)?.unconfirmed).toMatchObject([{ id: "maya", state: "refused" }]);
  }).pipe(Effect.scoped, Effect.provide(makeService(layerMoved).layer));
});

it.effect("tells someone invited to a single thread to confirm before they lose it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO shared_thread_people VALUES ('sam', ${sam}, 'Sam', ${issuer}, 'sam')`;
    yield* sql`INSERT INTO shared_thread_invites (invite_id, person_id, thread_id, created_at)
      VALUES ('invite', 'sam', 'thread', '1970-01-01')`;
    const { events } = yield* Multiplayer.Multiplayer;
    const told = yield* events({ memberId: MemberId.make("invited:sam"), scopes: [] }).pipe(
      Stream.tap((event) =>
        "type" in event && event.type === "snapshot" ? require(true) : Effect.void,
      ),
      Stream.filter((event) => "type" in event && event.type === "people"),
      Stream.runHead,
    );
    expect(Option.getOrThrow(told)).toMatchObject({
      people: { emailRule: { required: true, confirmBy: "1970-01-04T00:00:00.000Z" } },
    });
  }).pipe(Effect.scoped, Effect.provide(makeService().layer)),
);
