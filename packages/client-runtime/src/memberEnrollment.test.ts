import { expect, it } from "@effect/vitest";
import { MemberKeyProof } from "@t3tools/contracts/multiplayer";
import { verifyMemberChallenge } from "@t3tools/shared/memberIdentity";
import { COMMONS_SIGN_IN_CODE } from "@t3tools/shared/remote";
import { mSource } from "gt-i18n";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { ConnectionBlockedError, ConnectionTransientError } from "./connection/model.ts";
import { translatableDetail } from "./errors/translatable.ts";
import { enrollmentFailure, joinIntro, joinRemedy } from "./memberJoin.ts";
import {
  acceptMemberCallback,
  enrollMember,
  openMemberCallback,
  readSignInReturn,
  type SignInAttempt,
  secureMemberIdentity,
  type MemberDevice,
  MemberEnrollmentError,
} from "./memberEnrollment.ts";

const origin = "https://work.example.com";
const START = "/api/auth/member/sign-in/start";
const FINISH = "/api/auth/member/sign-in/finish";
const ENROLL = "/api/auth/member/enroll";
const LINK = `z3e_${"a".repeat(43)}`;
const OPEN_LINK = `z3i_${"a".repeat(43)}`;
const INVITATION = `z3t_${"a".repeat(43)}`;
const ENROLLED = { pairingCredential: "credential", memberId: "sam", memberName: "Sam" };
const refuse = (body: object) => Response.json(body, { status: 403 });
const needsEmail = () => refuse({ reason: "additional_factor_required", required: "email" });

const identity = secureMemberIdentity({
  read: async () => Buffer.alloc(32, 1).toString("base64url"),
  write: async () => {},
  random: () => new Uint8Array(32),
});

/** A commons and the browser someone signs in with, as far as an app sees them. */
const commons = (
  options: {
    readonly callback?: string;
    readonly challenge?: object;
    readonly start?: () => Response;
    readonly enroll?: () => Response;
    readonly finish?: (attempt: number) => Response;
    readonly attest?: (attempt: SignInAttempt) => Promise<string>;
    readonly ask?: MemberDevice["Service"]["ask"];
  } = {},
) => {
  const sent: Array<{
    readonly path: string;
    readonly body: Record<string, unknown>;
    readonly proof: string | null;
  }> = [];
  const opened: string[] = [];
  const asked: unknown[] = [];
  const count = (path: string) => sent.filter((request) => request.path === path).length;
  const device: MemberDevice["Service"] = {
    callback: options.callback ?? "z3://attest",
    identity,
    ask:
      options.ask ??
      (async (service) => {
        asked.push(service);
        return true;
      }),
    attest: async (url, attempt) => {
      opened.push(url);
      return (
        options.attest ??
        (async ({ callback, state, jkt }) => `${callback}#code=a%2Bcode&state=${state}&key=${jkt}`)
      )(attempt);
    },
    fetch: async (url, init) => {
      const request = new Request(url, init);
      const path = request.url.slice(origin.length);
      const body = await request.json();
      if (path === "/api/auth/member/challenge") {
        return Response.json({
          environmentId: "work",
          nonce: "nonce",
          methods: ["key", "email"],
          keyAlgorithms: ["mldsa65"],
          challengeToken: "signed",
          ...options.challenge,
        });
      }
      sent.push({ path, body, proof: request.headers.get("DPoP") });
      if (path === START) {
        const number = count(START);
        return (
          options.start?.() ??
          Response.json({
            url: "https://id.example.com/authorize?x=1",
            state: `state-${number}`,
            attempt: `attempt-${number}`,
          })
        );
      }
      if (path === ENROLL) return options.enroll?.() ?? refuse({ reason: "invalid" });
      return options.finish?.(count(FINISH)) ?? Response.json(ENROLLED);
    },
  };
  const input = {
    baseUrl: origin,
    code: COMMONS_SIGN_IN_CODE,
    device,
    environmentId: "work",
    signer: {
      thumbprint: Effect.succeed("transport"),
      createProof: ({ url }: { readonly url: string }) => Effect.succeed(`proof for ${url}`),
    },
  };
  const paths = () => sent.map(({ path }) => path.slice(path.lastIndexOf("/") + 1));
  return { input, sent, opened, asked, paths };
};

const decodeProof = Schema.decodeUnknownSync(MemberKeyProof);
/** Who signed a request, for the nonce it had to sign. */
const signerOf = (body: Record<string, unknown> | undefined, nonce: string) => {
  const keyProof = decodeProof(body?.keyProof);
  return verifyMemberChallenge(keyProof, {
    environmentId: "work",
    nonce,
    dpopJkt: "transport",
  });
};

it.effect("lets a key or an open link in without the browser", () =>
  Effect.gen(function* () {
    const own = yield* Effect.promise(identity);
    for (const code of [COMMONS_SIGN_IN_CODE, "z3m_key", OPEN_LINK]) {
      const { input, sent, paths } = commons({ enroll: () => Response.json(ENROLLED) });
      expect((yield* enrollMember({ ...input, code })).pairingCredential).toBe("credential");
      expect(paths(), code).toEqual(["enroll"]);
      expect(sent[0]?.body.inviteToken).toBe(code === OPEN_LINK ? OPEN_LINK : undefined);
      expect(yield* Effect.promise(() => signerOf(sent[0]?.body, "nonce"))).toBe(own.id);
    }
    const plain = commons({ enroll: () => Response.json(ENROLLED) });
    const unsigned = { ...plain.input, signer: undefined, code: OPEN_LINK };
    expect((yield* Effect.flip(enrollMember(unsigned))).reason).toBe("wrong_address");
    const elsewhere = { ...plain.input, environmentId: "other" };
    expect((yield* Effect.flip(enrollMember(elsewhere))).reason).toBeUndefined();
    expect(plain.sent).toEqual([]);
  }),
);

it.effect("takes a link and the key along when its person has to sign in with an email", () =>
  Effect.gen(function* () {
    const own = yield* Effect.promise(identity);
    const { input, sent, asked, opened } = commons({ enroll: needsEmail });
    expect((yield* enrollMember({ ...input, code: LINK })).pairingCredential).toBe("credential");
    expect(asked).toEqual([
      { host: "id.example.com", commons: "work.example.com", isAgain: false },
    ]);
    expect(opened).toEqual(["https://id.example.com/authorize?x=1"]);
    expect(sent.map(({ path, proof }) => [path, proof])).toEqual(
      [ENROLL, START, FINISH].map((path) => [path, `proof for ${origin}${path}`]),
    );
    expect(sent[1]?.body).toEqual({ callback: "z3://attest" });
    expect(sent[2]?.body).toMatchObject({
      code: "a+code",
      state: "state-1",
      inviteToken: LINK,
    });
    expect(yield* Effect.promise(() => signerOf(sent[2]?.body, "attempt-1"))).toBe(own.id);

    // A recorded key whose person needs an email too. The internal code stays here.
    const keyed = commons({ enroll: needsEmail });
    yield* enrollMember(keyed.input);
    expect(keyed.sent[2]?.body.inviteToken).toBeUndefined();
    expect(yield* Effect.promise(() => signerOf(keyed.sent[2]?.body, "attempt-1"))).toBe(own.id);
  }),
);

it.effect("signs in by email alone where the key is unknown or an invitation is for a thread", () =>
  Effect.gen(function* () {
    const unknown = commons();
    yield* enrollMember(unknown.input);
    expect(unknown.paths()).toEqual(["enroll", "start", "finish"]);
    expect(unknown.sent[2]?.body).toEqual({ code: "a+code", state: "state-1" });

    const invited = commons({
      challenge: { methods: ["email"] },
      finish: () => Response.json({ ...ENROLLED, threadId: "thread" }),
    });
    const result = yield* enrollMember({ ...invited.input, code: INVITATION });
    expect(result.threadId).toBe("thread");
    expect(invited.paths()).toEqual(["start", "finish"]);
    expect(invited.sent[1]?.body).toEqual({
      code: "a+code",
      state: "state-1",
      inviteToken: INVITATION,
    });

    // Where it is the only way in, the account says who someone is, whatever link they have.
    for (const code of [COMMONS_SIGN_IN_CODE, LINK, INVITATION]) {
      const closed = commons({ challenge: { ownSignIn: true } });
      yield* enrollMember({ ...closed.input, code });
      expect(closed.sent[1]?.body, code).toEqual({ code: "a+code", state: "state-1" });
    }
  }),
);

it.effect("asks for a second sign-in where the key turns out to be needed, and only then", () =>
  Effect.gen(function* () {
    const keyRequired = () => refuse({ reason: "key_required" });
    const closed = commons({
      challenge: { ownSignIn: true },
      finish: (attempt) => (attempt === 1 ? keyRequired() : Response.json(ENROLLED)),
    });
    yield* enrollMember(closed.input);
    expect(closed.paths()).toEqual(["start", "finish", "start", "finish"]);
    expect(closed.asked).toMatchObject([{ isAgain: false }, { isAgain: true }]);
    expect(closed.sent[1]?.body.keyProof).toBeUndefined();
    const own = yield* Effect.promise(identity);
    expect(yield* Effect.promise(() => signerOf(closed.sent[3]?.body, "attempt-2"))).toBe(own.id);

    const without = commons({ challenge: { ownSignIn: true }, finish: keyRequired });
    expect((yield* Effect.flip(enrollMember(without.input))).reason).toBe("key_required");
    expect(without.paths()).toEqual(["start", "finish", "start", "finish"]);
    // The commons has just said that it does not know the key.
    const unknown = commons({ finish: keyRequired });
    expect((yield* Effect.flip(enrollMember(unknown.input))).reason).toBe("key_required");
    expect(unknown.paths()).toEqual(["enroll", "start", "finish"]);
  }),
);

it.effect("says plainly what an older server or one without a service cannot do", () =>
  Effect.gen(function* () {
    const older = {
      "has no such path": () => new Response("Not Found", { status: 404 }),
      "names no attempt": () =>
        Response.json({ url: "https://id.example.com/authorize", state: "state" }),
    };
    for (const [what, start] of Object.entries(older)) {
      for (const code of [COMMONS_SIGN_IN_CODE, LINK, INVITATION]) {
        const { input, opened } = commons({ enroll: needsEmail, start });
        expect((yield* Effect.flip(enrollMember({ ...input, code }))).reason, what).toBe(
          "outdated",
        );
        expect(opened).toEqual([]);
      }
      const keyed = commons({ enroll: () => Response.json(ENROLLED), start });
      expect((yield* enrollMember(keyed.input)).memberId).toBe("sam");
    }
    for (const code of [LINK, INVITATION]) {
      const { input } = commons({ challenge: { methods: ["key"] }, enroll: needsEmail });
      expect((yield* Effect.flip(enrollMember({ ...input, code }))).reason).toBe("no_service");
    }
    // A link that has ended never gets as far as an email.
    const ended = commons();
    expect((yield* Effect.flip(enrollMember({ ...ended.input, code: LINK }))).reason).toBe(
      "link_invalid",
    );
    expect(ended.paths()).toEqual(["enroll"]);
  }),
);

it("takes a finished sign-in only at this app's own address", () => {
  expect(acceptMemberCallback("z3://attest#state=a")).toBe(true);
  // From a browser that was still open when the app was updated.
  expect(acceptMemberCallback("z3://attest#nonce=a&emailJwt=b")).toBe(true);
  for (const url of [
    "acme-desk://attest#state=a",
    "t3code://attest#state=a",
    "z3://attest/x#state=a",
    "https://attest#state=a",
  ])
    expect(acceptMemberCallback(url), url).toBe(false);
});

const waitingAttempt: SignInAttempt = {
  state: "own",
  attempt: "attempt",
  jkt: "transport",
  environmentId: "work",
  origin,
  callback: "z3://attest",
  expiresAtEpochMs: 300_000,
};

it("leaves a sign-in waiting for its own return, whatever else comes back", async () => {
  const settled: string[] = [];
  const signIn = openMemberCallback("https://id.example.com", () => {}, waitingAttempt).then(
    (url) => {
      settled.push(url);
      return url;
    },
  );
  for (const url of [
    "z3://attest",
    "Z3://ATTEST#code=a&state=own&key=transport",
    "z3://attest?code=a&state=own&key=transport",
    "z3://attest#code=a&state=own",
    "z3://attest#code=a&state=own&key=other",
    "z3://attest#state=own&key=transport",
    "z3://attest#nonce=own&emailJwt=a",
    "z3://attest#%",
  ])
    expect(acceptMemberCallback(url), url).toBe(true);
  await Promise.resolve();
  expect(settled).toEqual([]);
  acceptMemberCallback("z3://attest#code=a&state=own&key=transport");
  expect(await signIn).toBe("z3://attest#code=a&state=own&key=transport");
});

it.effect("sends nothing on when a sign-in did not come back as it should", () =>
  Effect.gen(function* () {
    const reasonOf = Effect.fnUntraced(function* (options: Parameters<typeof commons>[0]) {
      const { input, sent } = commons(options);
      const { reason } = yield* Effect.flip(enrollMember(input));
      return [reason, sent.filter(({ path }) => path === FINISH).length];
    });
    const back = (hash: string) => ({
      attest: async ({ callback }: SignInAttempt) => `${callback}#${hash}`,
    });
    const own = "state=state-1&key=transport";
    for (const hash of [
      "code=a&state=other&key=transport",
      "code=a&key=transport",
      "code=a",
      `code=a&${own}&state=other`,
      // Started with someone else's key, or by a server that does not say whose.
      "code=a&state=state-1&key=other",
      "code=a&state=state-1",
      `code=a&${own}&key=other`,
      "error=access_denied&state=state-1&key=other",
    ])
      expect(yield* reasonOf(back(hash)), hash).toEqual(["not_finished", 0]);
    expect(yield* reasonOf(back(`error=access_denied&${own}`))).toEqual(["declined", 0]);
    expect(yield* reasonOf(back(`error=server_error&${own}`))).toEqual(["unavailable", 0]);
    expect(yield* reasonOf({ attest: async () => `https://evil.example/#code=a&${own}` })).toEqual([
      "not_finished",
      0,
    ]);
    expect(yield* reasonOf({ attest: () => Promise.reject(new Error("Closed")) })).toEqual([
      "not_finished",
      0,
    ]);
    for (const reason of [
      "not_invited",
      "link_invalid",
      "other_person",
      "email_missing",
      "email_unverified",
      "expired",
    ])
      expect(yield* reasonOf({ finish: () => refuse({ reason }) })).toEqual([reason, 1]);
    expect(yield* reasonOf({ finish: () => refuse({ reason: "something new" }) })).toEqual([
      "unavailable",
      1,
    ]);
    const { input } = commons({
      ask: async () => false,
      attest: async () => expect.unreachable("The browser opened"),
    });
    const exit = yield* Effect.exit(enrollMember(input));
    expect(exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
  }),
);

it.effect("opens only a web address over https, and only from the commons's own page", () =>
  Effect.gen(function* () {
    for (const url of [
      "http://id.example.com/authorize",
      "http://localhost:4000/authorize",
      "javascript:alert(1)",
      "https://good.example@id.example.com/authorize",
      "z3://attest",
      `https://id.example.com/?x=${"a".repeat(8192)}`,
    ]) {
      const { input, opened } = commons({
        start: () => Response.json({ url, state: "state", attempt: "attempt" }),
        ask: async () => expect.unreachable("The person was asked"),
      });
      expect((yield* Effect.flip(enrollMember(input))).reason, url).toBe("unavailable");
      expect(opened).toEqual([]);
    }
    const page = commons({ callback: `${origin}/pair` });
    expect((yield* enrollMember(page.input)).pairingCredential).toBe("credential");
    const elsewhere = commons({ callback: "https://app.example.com/pair" });
    expect((yield* Effect.flip(enrollMember(elsewhere.input))).reason).toBe("wrong_address");
    expect(elsewhere.paths()).toEqual(["enroll"]);
  }),
);

it.effect("finishes a sign-in the page left for, once and only for the commons it began at", () =>
  Effect.gen(function* () {
    const { input, sent, opened } = commons({ callback: `${origin}/pair` });
    const attempt: SignInAttempt = {
      ...waitingAttempt,
      state: "kept",
      callback: `${origin}/pair`,
      inviteToken: LINK,
      key: "sent",
    };
    const response = `${attempt.callback}#code=a&state=kept&key=transport`;
    const resumed = (kept: SignInAttempt) =>
      enrollMember({ ...input, resume: { attempt: kept, response } });
    expect((yield* resumed(attempt)).pairingCredential).toBe("credential");
    expect(sent).toMatchObject([{ body: { code: "a", state: "kept", inviteToken: LINK } }]);
    yield* Effect.promise(() => signerOf(sent[0]?.body, "attempt"));
    expect(opened).toEqual([]);

    for (const foreign of [
      { origin: "https://other.example.com" },
      { environmentId: "other" },
      // Kept by this page before its key changed.
      { jkt: "earlier" },
    ])
      expect((yield* Effect.flip(resumed({ ...attempt, ...foreign }))).reason).toBe("not_finished");
    expect(readSignInReturn(response, attempt)).toEqual({ code: "a" });
    yield* TestClock.adjust("5 minutes");
    expect((yield* Effect.flip(resumed(attempt))).reason).toBe("expired");
    expect(sent).toHaveLength(1);
  }),
);

it("says what can help after a failed join, on the web and through a connection", () => {
  const remedies = (code: string, error?: MemberEnrollmentError) => {
    const words = enrollmentFailure(error, code);
    const connection = new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(words),
    });
    return [joinRemedy(words), joinRemedy(connection)];
  };
  const failed = (reason: MemberEnrollmentError["reason"] & string) =>
    new MemberEnrollmentError({ reason });
  for (const code of [COMMONS_SIGN_IN_CODE, LINK, INVITATION]) {
    expect(remedies(code, failed("not_invited"))).toEqual(["other-email", "other-email"]);
    expect(remedies(code, failed("other_person"))).toEqual(["other-email", "other-email"]);
    expect(remedies(code, failed("link_invalid"))).toEqual(["other-link", "other-link"]);
    expect(remedies(code, failed("unavailable"))).toEqual(["retry", "retry"]);
  }
  // A one-time code that needs no email can only fail because it is spent.
  expect(remedies(OPEN_LINK)).toEqual(["other-link", "other-link"]);
  expect(remedies(LINK)).toEqual(["retry", "retry"]);
  expect(joinRemedy(new ConnectionTransientError({ reason: "network", detail: "No" }))).toBe(
    "retry",
  );
  // The link is for another email, or this device has another person's key.
  expect(enrollmentFailure(failed("other_person"), LINK)).not.toBe(
    enrollmentFailure(failed("other_person"), COMMONS_SIGN_IN_CODE),
  );
});

it("mentions an email only to someone who needs one", () => {
  const intro = (code: string, emailSignIn: boolean, ownSignIn = false) =>
    joinIntro(code, { emailSignIn, ownSignIn }, mSource);
  const invited = "You’re invited to work here with other people and their AI agents.";
  const byEmail = `${invited} Sign in with the email address you were invited with.`;
  const once = "This link lets in one device, once.";
  expect(intro(COMMONS_SIGN_IN_CODE, true)).toBe(byEmail);
  expect(intro(COMMONS_SIGN_IN_CODE, false, true)).toBe(byEmail);
  expect(intro(COMMONS_SIGN_IN_CODE, false)).toBe(invited);
  expect(intro(LINK, true)).toBe(`${byEmail} ${once}`);
  expect(intro(OPEN_LINK, true)).toBe(`${invited} ${once}`);
});
