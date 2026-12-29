import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it, vi } from "@effect/vitest";
import {
  EMAIL_ATTESTATION_TYP,
  EMAIL_ATTESTATION_REQUEST_TYP,
  importAttester,
  verifyEmailAttestation,
} from "@t3tools/shared/emailAttestation";
import { verifyRelayKeyManifest } from "@t3tools/shared/relayJwt";
import * as Effect from "effect/Effect";
import * as Jwk from "effect/jose/Jwk";
import * as Jws from "effect/jose/Jws";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import worker from "./emailAttester.ts";

it.effect(
  "requires an Access app assertion and confirmed, device-bound, environment-signed sign-in",
  () =>
    Effect.gen(function* () {
      const env: {
        ACCESS_ISSUER: string;
        ACCESS_AUD: string;
        ATTESTER_ORIGIN: string;
        ATTESTER_SEED: string;
        CALLBACKS?: string;
      } = {
        ACCESS_ISSUER: "https://team.example.com",
        ACCESS_AUD: "app-aud",
        ATTESTER_ORIGIN: "https://auth.example.com",
        ATTESTER_SEED: Buffer.alloc(32, 3).toString("base64url"),
      };
      const now = 1800000000;
      const clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
      yield* TestClock.setTime(now * 1000);
      const envKeyPair = yield* Effect.promise(() =>
        crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]),
      );
      const envKeyDer = new Uint8Array(
        yield* Effect.promise(() => crypto.subtle.exportKey("spki", envKeyPair.publicKey)),
      );
      const envKeySpki = Buffer.from(envKeyDer).toString("base64url");
      const envKeyThumbprint = Buffer.from(
        new Uint8Array(yield* Effect.promise(() => crypto.subtle.digest("SHA-256", envKeyDer))),
      ).toString("base64url");

      const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const signRequest = async (overrides: Record<string, unknown> = {}) => {
        const input =
          encoded({ alg: "EdDSA", typ: EMAIL_ATTESTATION_REQUEST_TYP }) +
          "." +
          encoded({
            aud: env.ATTESTER_ORIGIN,
            envId: "env",
            envKey: envKeySpki,
            origin: "https://work.example.com",
            callback: "https://work.example.com/pair",
            nonce: binding.nonce,
            jkt: binding.dpopJkt,
            device: "Laptop",
            iat: now,
            exp: now + 300,
            ...overrides,
          });
        const sig = await crypto.subtle.sign(
          { name: "Ed25519" },
          envKeyPair.privateKey,
          Buffer.from(input),
        );
        return input + "." + Buffer.from(sig).toString("base64url");
      };

      const binding = {
        environmentId: "env",
        envKey: envKeyThumbprint,
        nonce: "a".repeat(43),
        dpopJkt: "b".repeat(43),
      };
      const makeUrl = async (overrides: Record<string, unknown> = {}) => {
        const target = new URL("/attest", env.ATTESTER_ORIGIN);
        target.search = new URLSearchParams({ req: await signRequest(overrides) }).toString();
        return target;
      };
      const url = yield* Effect.promise(() => makeUrl());

      const pair = yield* Effect.promise(() =>
        crypto.subtle.generateKey(
          {
            name: "RSASSA-PKCS1-v1_5",
            hash: "SHA-256",
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
          },
          true,
          ["sign", "verify"],
        ),
      );
      const jwk = yield* Effect.promise(() => crypto.subtle.exportKey("jwk", pair.publicKey));
      const signAccess = async (type: string) => {
        const input =
          encoded({ alg: "RS256", kid: "access" }) +
          "." +
          encoded({
            iss: env.ACCESS_ISSUER,
            aud: [env.ACCESS_AUD],
            exp: now + 300,
            iat: now - 1,
            type,
            email: " A+B@example.com ",
            sub: "person",
          });
        const sig = await crypto.subtle.sign(
          "RSASSA-PKCS1-v1_5",
          pair.privateKey,
          Buffer.from(input),
        );
        return input + "." + Buffer.from(sig).toString("base64url");
      };
      const assertion = yield* Effect.promise(() => signAccess("app"));
      const request = (headers: Record<string, string>, body?: string, targetUrl: URL = url) =>
        Effect.promise(() =>
          worker.fetch(
            new Request(targetUrl, { headers, ...(body ? { method: "POST", body } : {}) }),
            env,
          ),
        );
      const access = { "Cf-Access-Jwt-Assertion": assertion };
      const jwks = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => Response.json({ keys: [{ ...jwk, kid: "access" }] }));
      try {
        expect((yield* request({ cookie: "CF_Authorization=" + assertion })).status).toBe(403);
        expect(
          (yield* request({
            "Cf-Access-Jwt-Assertion": yield* Effect.promise(() => signAccess("service")),
          })).status,
        ).toBe(403);
        const page = yield* request(access);
        const html = yield* Effect.promise(() => page.text());
        expect(html).toContain("a+b@example.com");
        expect(html).toContain("work.example.com");
        expect(html).toContain("Laptop");
        expect(html).not.toContain("emailJwt");
        const headers = {
          ...access,
          cookie: page.headers.get("set-cookie")!.split(";")[0]!,
          origin: env.ATTESTER_ORIGIN,
          "content-type": "application/x-www-form-urlencoded",
        };
        expect((yield* request(headers, "csrf=invalid")).status).toBe(403);
        const body = "csrf=" + html.match(/name="csrf" value="([^"]+)"/u)![1];
        expect(
          (yield* request({ ...headers, origin: "https://other.example.com" }, body)).status,
        ).toBe(403);
        const result = yield* request(headers, body);
        expect(result.status).toBe(303);
        const token = new URLSearchParams(
          new URL(result.headers.get("location")!).hash.slice(1),
        ).get("emailJwt")!;
        const keys = yield* Effect.promise(
          async () =>
            (await (await worker.fetch(new Request(new URL("/keys", url)), env)).json()) as {
              token: string;
              spki: string;
            },
        );
        const pem =
          "-----BEGIN PUBLIC KEY-----\n" +
          Buffer.from(keys.spki, "base64url").toString("base64") +
          "\n-----END PUBLIC KEY-----";
        const pin = yield* importAttester(env.ATTESTER_ORIGIN, pem);
        expect(
          (yield* verifyRelayKeyManifest({
            issuer: pin.issuer,
            token: keys.token,
            trusted: new Map([[pin.kid, pin.key]]),
          })).generation,
        ).toBe(1);
        expect((yield* verifyEmailAttestation(pin, token, binding)).sub).toBe("person");
        for (const change of [
          { environmentId: "sibling" },
          { envKey: "wrong-env-key" },
          { dpopJkt: "other" },
          { nonce: "other" },
        ]) {
          expect(
            yield* Effect.isFailure(verifyEmailAttestation(pin, token, { ...binding, ...change })),
          ).toBe(true);
        }
        yield* TestClock.adjust("60 seconds");
        expect(yield* Effect.isFailure(verifyEmailAttestation(pin, token, binding))).toBe(true);

        const answer = Effect.fnUntraced(function* (
          overrides: Record<string, unknown>,
          sent: Record<string, string> = access,
        ) {
          const next = yield* Effect.promise(() => makeUrl(overrides));
          const response = yield* request(sent, undefined, next);
          return [response.status, yield* Effect.promise(() => response.text())] as const;
        });

        // Any HTTPS origin works automatically when its callback is same-origin /pair or z3://attest.
        const [work, relay, other] = ["work", "relay", "other"].map(
          (name) => `https://${name}.example.com`,
        ) as [string, string, string];
        expect((yield* answer({ origin: relay, callback: relay + "/pair" }))[0]).toBe(200);
        expect((yield* answer({ origin: relay, callback: "z3://attest" }))[0]).toBe(200);
        // Plain HTTP origin allows installed app callback only, never a web callback.
        expect(
          (yield* answer({ origin: "http://100.64.0.1:3773", callback: "z3://attest" }))[0],
        ).toBe(200);
        expect(
          (yield* answer({
            origin: "http://100.64.0.1:3773",
            callback: "http://100.64.0.1:3773/pair",
          }))[0],
        ).toBe(403);
        // Cross-origin callback is refused unless listed in optional CALLBACKS.
        expect((yield* answer({ origin: work, callback: other + "/pair" }))[0]).toBe(403);
        env.CALLBACKS = JSON.stringify([other + "/pair"]);
        expect((yield* answer({ origin: work, callback: other + "/pair" }))[0]).toBe(200);
        delete env.CALLBACKS;

        // Expired, wrong audience, or tampered signed requests are refused.
        expect((yield* answer({ iat: now + 10 }))[0]).toBe(200);
        expect((yield* answer({ iat: now + 30 }))[0]).toBe(403);
        expect((yield* answer({ exp: now - 1 }))[0]).toBe(403);
        expect((yield* answer({ aud: "https://other-attester.example.com" }))[0]).toBe(403);
        const tampered = new URL("/attest", env.ATTESTER_ORIGIN);
        tampered.search = new URLSearchParams({
          req: (yield* Effect.promise(() => signRequest())).slice(0, -4) + "AAAA",
        }).toString();
        expect((yield* request(access, undefined, tampered)).status).toBe(403);
        expect((yield* answer({}, {}))[0]).toBe(403);
      } finally {
        jwks.mockRestore();
        clock.mockRestore();
      }
    }).pipe(Effect.provide(NodeCrypto.layer)),
);

it.effect("accepts an ML-DSA-87 pin and rejects a classical attestation key", () =>
  Effect.gen(function* () {
    const issuer = "https://auth.example.com";
    const binding = { environmentId: "work", nonce: "nonce", dpopJkt: "device", envKey: "machine" };
    const pair = yield* Jwk.generateKeyPair({ algorithm: "ML-DSA-87" });
    const publicKey = yield* Jwk.importPublic(pair.publicKey, "ML-DSA-87");
    const pin = yield* importAttester(issuer, yield* Jwk.exportSpki(publicKey, { format: "pem" }));
    const token = yield* Jws.sign(
      new TextEncoder().encode(
        JSON.stringify({
          email: "sam@example.com",
          sub: "sam",
          iss: issuer,
          aud: "env:work",
          env_key: binding.envKey,
          nonce: binding.nonce,
          cnf: { jkt: binding.dpopJkt },
          iat: 0,
          exp: 60,
        }),
      ),
      yield* Jwk.importPrivate(pair.privateKey, "ML-DSA-87"),
      { typ: EMAIL_ATTESTATION_TYP, kid: pin.kid },
    );
    expect((yield* verifyEmailAttestation(pin, Redacted.value(token), binding)).sub).toBe("sam");
    const other = yield* Jwk.generateKeyPair({ algorithm: "EdDSA" });
    const pem = yield* Jwk.exportSpki(yield* Jwk.importPublic(other.publicKey, "EdDSA"), {
      format: "pem",
    });
    expect(yield* Effect.isFailure(importAttester(issuer, pem))).toBe(true);
  }).pipe(Effect.provide(NodeCrypto.layer)),
);
