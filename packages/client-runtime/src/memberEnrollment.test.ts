import { expect, it } from "@effect/vitest";
import { MemberEnrollRequest } from "@t3tools/contracts/multiplayer";
import { verifyMemberChallenge } from "@t3tools/shared/memberIdentity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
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
      const observed: string[] = [];
      const device: MemberDevice["Service"] = {
        label: "Mobile",
        callback: "z3://attest",
        identity,
        attest: async (url) => {
          expect(new URL(url).searchParams.get("req")).toBe("signed-attester-request");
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
              attesterUrl: "https://auth.example.com/attest",
              attesterRequest: "signed-attester-request",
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
