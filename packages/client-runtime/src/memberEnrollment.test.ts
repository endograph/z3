import { expect, it } from "@effect/vitest";
import { MemberEnrollRequest } from "@t3tools/contracts/multiplayer";
import { verifyMemberChallenge } from "@t3tools/shared/memberIdentity";
import { COMMONS_SIGN_IN_CODE } from "@t3tools/shared/remote";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  acceptMemberCallback,
  confirmMemberEmail,
  enrollMember,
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
