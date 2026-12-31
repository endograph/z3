import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { MemberEnrollRequest } from "@t3tools/contracts/multiplayer";
import { verifyMemberChallenge } from "@t3tools/shared/memberIdentity";
import { COMMONS_SIGN_IN_CODE } from "@t3tools/shared/remote";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import {
  acceptMemberCallback,
  confirmMemberEmail,
  enrollMember,
  openMemberCallback,
  readSignInReturn,
  type SignInAttempt,
  secureMemberIdentity,
  type MemberDevice,
} from "./memberEnrollment.ts";

const decodeRequest = Schema.decodeUnknownSync(MemberEnrollRequest);

it.effect(
  "uses one persistent identity across the key and email steps and refuses unrelated callbacks",
  () =>
    Effect.gen(function* () {
      let seed: string | undefined;
      const storage = {
        read: async () => seed,
        write: async (_: string, value: string) => {
          seed = value;
        },
        random: () => crypto.getRandomValues(new Uint8Array(32)),
      };
      const first = yield* Effect.promise(secureMemberIdentity(storage));
      const identity = secureMemberIdentity(storage);
      const origin = "https://work.example.com";
      const binding = { environmentId: "work", nonce: "nonce", dpopJkt: "transport" };
      const requestOf = (claims: object) =>
        ["{}", JSON.stringify(claims), "signature"]
          .map((part) => Buffer.from(part).toString("base64url"))
          .join(".");
      const own = { envId: "work", nonce: "nonce", callback: "z3://attest", jkt: "transport" };
      let attesterUrl = "https://auth.example.com/attest";
      let attesterRequest = requestOf(own);
      const observed: string[] = [];
      const asked: unknown[] = [];
      const device: MemberDevice["Service"] = {
        label: "Mobile",
        callback: "z3://attest",
        identity,
        ask: async (service) => {
          asked.push(service);
          return true;
        },
        attest: async (url) => {
          expect(new URL(url).searchParams.get("req")).toBe(attesterRequest);
          return "z3://attest#nonce=nonce&emailJwt=attestation";
        },
        fetch: async (url, init) => {
          const request = new Request(url, init);
          if (request.url === origin + "/api/auth/member/challenge") {
            expect(await request.json()).toEqual({
              callback: "z3://attest",
              device: "Mobile",
              dpopJkt: binding.dpopJkt,
            });
            return Response.json({
              ...binding,
              methods: ["key", "email"],
              keyAlgorithms: ["mldsa65"],
              challengeToken: "signed",
              attesterUrl,
              attesterName: `\u202e Example\n Co\u200b ${"!".repeat(100)}`,
              attesterRequest,
            });
          }
          expect(request.headers.get("DPoP")).toBe("proof");
          const body = decodeRequest(await request.json());
          observed.push(await verifyMemberChallenge(body.keyProof!, binding));
          return body.emailJwt === "attestation"
            ? Response.json({ pairingCredential: "credential", memberId: "sam", memberName: "Sam" })
            : Response.json(
                { reason: "additional_factor_required", required: "email" },
                { status: 403 },
              );
        },
      };
      const input = {
        baseUrl: origin,
        code: "z3m_key",
        device,
        signer: {
          thumbprint: Effect.succeed(binding.dpopJkt),
          createProof: () => Effect.succeed("proof"),
        },
      };
      expect((yield* enrollMember(input)).pairingCredential).toBe("credential");
      expect(observed).toEqual([first.id, first.id]);
      // The name is the environment's word, so the host comes with it and nothing in it can hide.
      expect(asked).toEqual([{ name: `Example Co ${"!".repeat(49)}`, host: "auth.example.com" }]);
      const back = yield* Effect.exit(
        enrollMember({
          ...input,
          code: "z3m_email",
          device: {
            ...device,
            ask: async () => false,
            attest: async () => expect.unreachable("The browser opened"),
          },
        }),
      );
      expect(back._tag === "Failure" && Cause.hasInterruptsOnly(back.cause)).toBe(true);
      // Nobody is even asked for a request made for another environment or device, or for an
      // address that is no sign-in service's.
      const unasked = enrollMember({
        ...input,
        code: "z3m_email",
        device: { ...device, ask: async () => expect.unreachable("The person was asked") },
      });
      for (const foreign of [
        { envId: "other" },
        { nonce: "other" },
        { callback: "https://work.example.com/pair" },
        { jkt: "other" },
      ]) {
        attesterRequest = requestOf({ ...own, ...foreign });
        expect(yield* Effect.flip(unasked)).toMatchObject({ _tag: "MemberEnrollmentError" });
      }
      attesterRequest = "not a request";
      expect(yield* Effect.flip(unasked)).toMatchObject({ _tag: "MemberEnrollmentError" });
      attesterRequest = requestOf(own);
      for (const url of ["https://[", "https://good.example@auth.example.com/attest"]) {
        attesterUrl = url;
        expect(yield* Effect.flip(unasked)).toMatchObject({ _tag: "MemberEnrollmentError" });
      }
      attesterUrl = "https://auth.example.com/attest";
      expect(yield* Effect.isFailure(enrollMember({ ...input, environmentId: "other" }))).toBe(
        true,
      );
      expect(
        yield* Effect.isFailure(
          enrollMember({
            ...input,
            code: "z3m_email",
            device: {
              ...device,
              attest: async () => "z3://attest#nonce=other&emailJwt=attestation",
            },
          }),
        ),
      ).toBe(true);
      expect(observed).toHaveLength(2);

      const code = `z3t_${"a".repeat(43)}`;
      const sent: unknown[] = [];
      const invited = yield* enrollMember({
        ...input,
        code,
        device: {
          ...device,
          fetch: async (url, init) => {
            if (String(url).endsWith("/challenge")) return device.fetch(url, init);
            sent.push(await new Request(url, init).json());
            return Response.json({
              pairingCredential: "credential",
              memberId: "invited:sam",
              memberName: "Sam",
              threadId: "thread",
            });
          },
        },
      });
      expect(invited.threadId).toBe("thread");
      // Email only, and never sent without it.
      expect(sent).toEqual([
        { challengeToken: "signed", inviteToken: code, emailJwt: "attestation" },
      ]);

      const confirmed: Request[] = [];
      const confirm = {
        ...input,
        device: {
          ...device,
          fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
            if (String(url).endsWith("/challenge")) return device.fetch(url, init);
            confirmed.push(new Request(url, init));
            return Response.json({});
          },
        },
      };
      yield* confirmMemberEmail(confirm);
      yield* confirmMemberEmail({
        ...confirm,
        authorize: () => Effect.succeed({ authorization: "DPoP token" }),
      });
      // A page has its cookie and proves its key. An app has its token, and sends no cookie.
      expect(
        confirmed.map(({ url, credentials, headers }) => [
          url,
          credentials,
          headers.get("DPoP") ?? headers.get("authorization"),
        ]),
      ).toEqual([
        [origin + "/api/auth/member/confirm", "same-origin", "proof"],
        [origin + "/api/auth/member/confirm", "omit", "DPoP token"],
      ]);
      expect(yield* Effect.promise(() => confirmed[0]!.json())).toEqual({
        challengeToken: "signed",
        emailJwt: "attestation",
      });
    }),
);

it.effect(
  "another app learns that a commons does not know it, instead of a failed invitation",
  () =>
    Effect.gen(function* () {
      const fetched: string[] = [];
      const attempt = (callback: string, code: string) =>
        Effect.flip(
          enrollMember({
            baseUrl: "https://work.example.com",
            code,
            signer: {
              thumbprint: Effect.succeed("transport"),
              createProof: () => Effect.succeed("proof"),
            },
            device: {
              label: "Desktop",
              callback,
              identity: secureMemberIdentity({
                read: async () => Buffer.alloc(32, 1).toString("base64url"),
                write: async () => {},
                random: () => new Uint8Array(32),
              }),
              ask: async () => expect.unreachable("The person was asked"),
              attest: async () => expect.unreachable("The browser opened"),
              fetch: async (url) => {
                fetched.push(String(url));
                return String(url).endsWith("/challenge")
                  ? Response.json({
                      environmentId: "work",
                      nonce: "nonce",
                      methods: ["key"],
                      keyAlgorithms: ["mldsa65"],
                      challengeToken: "signed",
                      attesterUrl: "https://auth.example.com/attest",
                    })
                  : Response.json({ reason: "denied" }, { status: 403 });
              },
            },
          }),
        );
      for (const code of [`z3t_${"a".repeat(43)}`, "z3m_email", COMMONS_SIGN_IN_CODE]) {
        expect((yield* attempt("acme-desk://attest", code)).reason, code).toBe("app_not_accepted");
        expect((yield* attempt("z3://attest", code)).reason, code).toBeUndefined();
      }
      // Refused for another reason than the email.
      expect(
        (yield* attempt("acme-desk://attest", `z3i_${"a".repeat(43)}`)).reason,
      ).toBeUndefined();
      expect(fetched).not.toHaveLength(0);
    }),
);

it("takes a finished sign-in only at this app's own address", () => {
  expect(acceptMemberCallback("z3://attest#nonce=a")).toBe(true);
  for (const url of [
    "acme-desk://attest#nonce=a",
    "t3code://attest#nonce=a",
    "z3://attest/x#nonce=a",
    "https://attest#nonce=a",
  ])
    expect(acceptMemberCallback(url), url).toBe(false);
});

it("leaves a sign-in waiting for its own return, whatever else comes back", async () => {
  const attempt: SignInAttempt = {
    state: "own",
    jkt: "transport",
    environmentId: "work",
    origin: "https://work.example.com",
    callback: "z3://attest",
    expiresAtEpochMs: 300_000,
  };
  const challenge = {
    environmentId: EnvironmentId.make("work"),
    nonce: "own",
    methods: [],
    keyAlgorithms: [],
    challengeToken: "signed",
  };
  const settled: string[] = [];
  const wait = (name: string, pending: Parameters<typeof openMemberCallback>[2]) =>
    openMemberCallback("https://id.example.com", () => {}, pending).then((url) => {
      settled.push(name);
      return url;
    });
  const signIn = wait("sign-in", attempt);
  const email = wait("email", challenge);
  for (const url of [
    "z3://attest",
    "Z3://ATTEST#code=a&state=own&key=transport",
    "z3://attest?code=a&state=own&key=transport",
    "z3://attest#code=a&state=own",
    "z3://attest#code=a&state=own&key=other",
    "z3://attest#state=own&key=transport",
    "z3://attest#nonce=own",
    "z3://attest#nonce=own&state=own&emailJwt=a",
    "z3://attest#nonce=other&emailJwt=a",
    "z3://attest#%",
  ])
    expect(acceptMemberCallback(url), url).toBe(true);
  await Promise.resolve();
  expect(settled).toEqual([]);
  acceptMemberCallback("z3://attest#nonce=own&emailJwt=a");
  expect(await email).toBe("z3://attest#nonce=own&emailJwt=a");
  expect(settled).toEqual(["email"]);
  acceptMemberCallback("z3://attest#code=a&state=own&key=transport");
  expect(await signIn).toBe("z3://attest#code=a&state=own&key=transport");
});

const ownService = (overrides: {
  readonly callback?: string;
  readonly url?: string;
  readonly refusal?: string;
  readonly attest?: (attempt: SignInAttempt) => Promise<string>;
  readonly ask?: MemberDevice["Service"]["ask"];
}) => {
  const origin = "https://work.example.com";
  const sent: Array<{
    readonly path: string;
    readonly body: unknown;
    readonly proof: string | null;
  }> = [];
  const opened: string[] = [];
  const device: MemberDevice["Service"] = {
    label: "Mobile",
    callback: overrides.callback ?? "z3://attest",
    identity: async () => expect.unreachable("A lasting key was used"),
    ask: overrides.ask ?? (async () => true),
    attest: async (url, attempt) => {
      opened.push(url);
      if (!("state" in attempt)) return expect.unreachable("This is no email sign-in");
      return (
        overrides.attest ??
        (async ({ callback, state, jkt }) => `${callback}#code=a%2Bcode&state=${state}&key=${jkt}`)
      )(attempt);
    },
    fetch: async (url, init) => {
      const request = new Request(url, init);
      const path = request.url.slice(origin.length);
      if (path === "/api/auth/member/challenge")
        return Response.json({
          environmentId: "work",
          nonce: "nonce",
          methods: [],
          keyAlgorithms: [],
          challengeToken: "signed",
          ownSignIn: true,
        });
      sent.push({ path, body: await request.json(), proof: request.headers.get("DPoP") });
      if (path === "/api/auth/member/sign-in/start")
        return Response.json({
          url: overrides.url ?? "https://id.example.com/authorize?x=1",
          state: "own-state",
        });
      return overrides.refusal === undefined
        ? Response.json({ pairingCredential: "credential", memberId: "sam", memberName: "Sam" })
        : Response.json({ reason: overrides.refusal }, { status: 403 });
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
  return { input, sent, opened, origin };
};

it.effect("signs in at the service of a commons's owner and hands its answer only to that", () =>
  Effect.gen(function* () {
    const asked: unknown[] = [];
    const { input, sent, opened, origin } = ownService({
      ask: async (service) => {
        asked.push(service);
        return true;
      },
    });
    expect((yield* enrollMember(input)).pairingCredential).toBe("credential");
    expect(asked).toEqual([{ name: "", host: "id.example.com", commons: "work.example.com" }]);
    expect(opened).toEqual(["https://id.example.com/authorize?x=1"]);
    const start = "/api/auth/member/sign-in/start";
    const finish = "/api/auth/member/sign-in/finish";
    expect(sent).toEqual([
      { path: start, body: { callback: "z3://attest" }, proof: `proof for ${origin}${start}` },
      {
        path: finish,
        body: { code: "a+code", state: "own-state" },
        proof: `proof for ${origin}${finish}`,
      },
    ]);
  }),
);

it.effect("sends nothing on when a sign-in did not come back as it should", () =>
  Effect.gen(function* () {
    const reasonOf = Effect.fnUntraced(function* (overrides: Parameters<typeof ownService>[0]) {
      const { input, sent } = ownService(overrides);
      const { reason } = yield* Effect.flip(enrollMember(input));
      return [reason, sent.filter(({ path }) => path.endsWith("/finish")).length];
    });
    const back = (hash: string) => ({
      attest: async ({ callback }: SignInAttempt) => `${callback}#${hash}`,
    });
    const own = "state=own-state&key=transport";
    for (const hash of [
      "code=a&state=other&key=transport",
      "code=a&key=transport",
      "code=a",
      `code=a&${own}&state=other`,
      // Started with someone else's key, or by a server that does not say whose.
      "code=a&state=own-state&key=other",
      "code=a&state=own-state",
      `code=a&${own}&key=other`,
      "error=access_denied&state=own-state&key=other",
      `code=a&${own}&emailJwt=x`,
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
    for (const reason of ["not_invited", "email_missing", "email_unverified", "expired"])
      expect(yield* reasonOf({ refusal: reason })).toEqual([reason, 1]);
    expect(yield* reasonOf({ refusal: "something new" })).toEqual(["unavailable", 1]);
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
    ]) {
      const { input, opened } = ownService({
        url,
        ask: async () => expect.unreachable("The person was asked"),
      });
      expect((yield* Effect.flip(enrollMember(input))).reason, url).toBe("unavailable");
      expect(opened).toEqual([]);
    }
    const long = ownService({ url: `https://id.example.com/?x=${"a".repeat(8192)}` });
    expect((yield* Effect.flip(enrollMember(long.input))).reason).toBe("unavailable");
    const page = ownService({ callback: "https://work.example.com/pair" });
    expect((yield* enrollMember(page.input)).pairingCredential).toBe("credential");
    const elsewhere = ownService({ callback: "https://app.example.com/pair" });
    expect((yield* Effect.flip(enrollMember(elsewhere.input))).reason).toBe("wrong_address");
    expect(elsewhere.sent).toEqual([]);
  }),
);

it.effect("finishes a sign-in the page left for, once and only for the commons it began at", () =>
  Effect.gen(function* () {
    const { input, sent, opened, origin } = ownService({
      callback: "https://work.example.com/pair",
    });
    const attempt: SignInAttempt = {
      state: "kept",
      jkt: "transport",
      environmentId: "work",
      origin,
      callback: "https://work.example.com/pair",
      expiresAtEpochMs: 300_000,
    };
    const response = `${attempt.callback}#code=a&state=kept&key=transport`;
    const resumed = (kept: SignInAttempt) =>
      enrollMember({ ...input, resume: { attempt: kept, response } });
    expect((yield* resumed(attempt)).pairingCredential).toBe("credential");
    expect(sent.map(({ body }) => body)).toEqual([{ code: "a", state: "kept" }]);
    expect(opened).toEqual([]);

    expect(
      (yield* Effect.flip(resumed({ ...attempt, origin: "https://other.example.com" }))).reason,
    ).toBe("not_finished");
    expect((yield* Effect.flip(resumed({ ...attempt, environmentId: "other" }))).reason).toBe(
      "not_finished",
    );
    // Kept by this page before its key changed.
    expect((yield* Effect.flip(resumed({ ...attempt, jkt: "earlier" }))).reason).toBe(
      "not_finished",
    );
    expect(readSignInReturn(response, attempt)).toEqual({ code: "a" });
    yield* TestClock.adjust("5 minutes");
    expect((yield* Effect.flip(resumed(attempt))).reason).toBe("expired");
    expect(sent).toHaveLength(1);
  }),
);
