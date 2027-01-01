import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it, vi } from "@effect/vitest";
import {
  BETA_PASS_REQUEST_TYP,
  betaPassIssuer,
  encodeBetaPassRequest,
  isBetaPassFor,
  readBetaPass,
} from "@t3tools/shared/betaPass";
import { computeDpopAccessTokenHash, computeDpopJwkThumbprint } from "@t3tools/shared/dpop";
import {
  EMAIL_ATTESTATION_TYP,
  EMAIL_ATTESTATION_REQUEST_TYP,
  importAttester,
  verifyEmailAttestation,
} from "@t3tools/shared/emailAttestation";
import { verifyRelayKeyManifest } from "@t3tools/shared/relayJwt";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Jwk from "effect/jose/Jwk";
import * as Jws from "effect/jose/Jws";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import { makeAuthorizer } from "../../../apps/server/src/multiplayer/Authorizer.ts";
import worker from "./emailAttester.ts";

const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = 1800000000;
const pemOf = (spki: string) =>
  `-----BEGIN PUBLIC KEY-----\n${Buffer.from(spki, "base64url").toString("base64")}\n-----END PUBLIC KEY-----`;
let groups = 0;
const makeEnv = (): Parameters<typeof worker.fetch>[1] => ({
  ACCESS_ISSUER: "https://team.example.com",
  ACCESS_AUD: "app-aud",
  ATTESTER_ORIGIN: "https://auth.example.com",
  ATTESTER_SEED: Buffer.alloc(32, 3).toString("base64url"),
  ACCESS_ACCOUNT_ID: "account",
  // The Worker keeps a group's list for a moment, so every list in a test is of another group.
  ACCESS_GROUP_ID: `group-${++groups}`,
  ACCESS_GROUP_TOKEN: "read-only",
  RENEWAL_KEY: Buffer.alloc(32, 4).toString("base64url"),
});
const groupOf = (...emails: ReadonlyArray<string>) => ({
  success: true,
  result: { include: emails.map((email) => ({ email: { email } })), exclude: [], require: [] },
});

/** Cloudflare Access in front of the Worker: who signed in, and the group that lists them. */
const makeAccess = async (env: ReturnType<typeof makeEnv>) => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  let list: () => Response | Promise<Response> = () => Response.json(groupOf("A+B@example.com"));
  const certs: { current: () => Promise<Response> } = {
    current: async () => Response.json({ keys: [{ ...jwk, kid: "access" }] }),
  };
  return {
    setList: (next: typeof list) => {
      list = next;
      env.ACCESS_GROUP_ID = `group-${++groups}`;
    },
    /** What Cloudflare has now, where the Worker may still know what it had before. */
    changeList: (next: typeof list) => {
      list = next;
    },
    certs,
    sign: async (type: string, email = " A+B@example.com ") => {
      const input =
        encoded({ alg: "RS256", kid: "access" }) +
        "." +
        encoded({
          iss: env.ACCESS_ISSUER,
          aud: [env.ACCESS_AUD],
          exp: now + 300,
          iat: now - 1,
          type,
          email,
          sub: "person",
        });
      const sig = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        pair.privateKey,
        Buffer.from(input),
      );
      return input + "." + Buffer.from(sig).toString("base64url");
    },
    fetch: vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init): Promise<Response> => {
        // As the Workers runtime does. Node allows it.
        if (init?.redirect === "error") throw new TypeError("Invalid redirect value");
        if (String(input).startsWith(env.ACCESS_ISSUER)) return certs.current();
        expect(String(input)).toBe(
          `https://api.cloudflare.com/client/v4/accounts/account/access/groups/${env.ACCESS_GROUP_ID}`,
        );
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer read-only");
        return list();
      }),
  };
};

it.effect(
  "requires an Access app assertion and confirmed, device-bound, environment-signed sign-in",
  () =>
    Effect.gen(function* () {
      const env = makeEnv();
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

      const accessApp = yield* Effect.promise(() => makeAccess(env));
      const signAccess = accessApp.sign;
      const assertion = yield* Effect.promise(() => signAccess("app"));
      const request = (headers: Record<string, string>, body?: string, targetUrl: URL = url) =>
        Effect.promise(() =>
          worker.fetch(
            new Request(targetUrl, { headers, ...(body ? { method: "POST", body } : {}) }),
            env,
          ),
        );
      const access = { "Cf-Access-Jwt-Assertion": assertion };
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
        expect(html).toContain("<title>Confirm Z3 sign-in</title>");
        const named = yield* Effect.promise(async () =>
          (
            await worker.fetch(new Request(url, { headers: access }), {
              ...env,
              SERVICE_NAME: "Example <Co>",
            })
          ).text(),
        );
        expect(named).toContain("<title>Confirm Example &lt;Co&gt; sign-in</title>");
        expect(named).not.toContain("Z3");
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
        const proved = yield* verifyEmailAttestation(pin, token, binding);
        expect(proved.sub).toBe("person");

        // A commons asks with it later. Only a list that was read says no.
        const check = (body: string) =>
          Effect.promise(async () => {
            const url = new URL("/check", env.ATTESTER_ORIGIN);
            const response = await worker.fetch(new Request(url, { method: "POST", body }), env);
            return [response.status, (await response.json()) as unknown];
          });
        const asked = JSON.stringify({ token: proved.check });
        expect(proved.check).not.toContain("example");
        const own = () => Response.json(groupOf("A+B@example.com"));
        const others = () => Response.json(groupOf("other@example.com"));
        const unread = () => new Response(null, { status: 500 });
        const reads = () =>
          accessApp.fetch.mock.calls.filter(([url]) => String(url).includes("/groups/")).length;
        accessApp.setList(own);
        const before = reads();
        for (let count = 0; count < 20; count++)
          expect(yield* check(asked)).toEqual([200, { listed: true }]);
        // Anyone with a token may ask without end, and Cloudflare limits how often it is read.
        expect(reads()).toBe(before + 1);
        accessApp.changeList(others);
        clock.mockReturnValue((now + 31) * 1000);
        expect(yield* check(asked)).toEqual([200, { listed: false }]);
        // Someone who was just added need not wait for that, and nobody makes it read each time.
        accessApp.changeList(own);
        expect((yield* request(access)).status).toBe(403);
        expect(reads()).toBe(before + 2);
        clock.mockReturnValue((now + 37) * 1000);
        expect((yield* request(access)).status).toBe(200);
        expect(yield* check(asked)).toEqual([200, { listed: true }]);
        expect(reads()).toBe(before + 3);
        clock.mockReturnValue(now * 1000);

        // Nor do many who ask at once, of a Worker that knows nothing yet.
        const atOnce = <A>(ask: Effect.Effect<A>, count: number) =>
          Effect.all(
            Array.from({ length: count }, () => ask),
            { concurrency: "unbounded" },
          );
        const readsOf = Effect.fnUntraced(function* <A>(ask: Effect.Effect<A>) {
          const start = reads();
          const answers = yield* ask;
          return [reads() - start, answers] as const;
        });
        accessApp.setList(own);
        const [once, answers] = yield* readsOf(atOnce(check(asked), 300));
        expect(once).toBe(1);
        expect(new Set(answers.map((answer) => JSON.stringify(answer)))).toEqual(
          new Set(['[200,{"listed":true}]']),
        );
        for (const [next, status] of [
          [others, 403],
          [unread, 503],
        ] as const) {
          accessApp.setList(next);
          const [count, pages] = yield* readsOf(atOnce(request(access), 10));
          expect(count).toBe(1);
          expect(new Set(pages.map((page) => page.status))).toEqual(new Set([status]));
          for (let again = 0; again < 5; again++)
            expect((yield* request(access)).status).toBe(status);
          expect((yield* readsOf(request(access)))[0]).toBe(0);
        }

        // A read that never ends holds nobody up for long.
        accessApp.setList(() => new Promise<Response>(() => {}));
        const started = reads();
        void worker.fetch(
          new Request(new URL("/check", env.ATTESTER_ORIGIN), { method: "POST", body: asked }),
          env,
        );
        yield* Effect.promise(() => vi.waitFor(() => expect(reads()).toBe(started + 1)));
        expect(yield* check(asked)).toEqual([503, { error: "unavailable" }]);
        accessApp.changeList(own);
        clock.mockReturnValue((now + 6) * 1000);
        expect(yield* check(asked)).toEqual([200, { listed: true }]);
        clock.mockReturnValue(now * 1000);
        accessApp.setList(unread);
        expect(yield* check(asked)).toEqual([503, { error: "unavailable" }]);
        accessApp.setList(own);
        const renewalKey = env.RENEWAL_KEY!;
        env.RENEWAL_KEY = Buffer.alloc(32, 9).toString("base64url");
        for (const unknown of [asked, JSON.stringify({ token: "x" }), "{}"])
          expect(yield* check(unknown)).toEqual([401, { error: "invalid_token" }]);
        delete env.RENEWAL_KEY;
        expect(yield* check(asked)).toEqual([503, { error: "unavailable" }]);
        env.RENEWAL_KEY = renewalKey;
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

        // Another app only when it is listed, and never by a name that is not an app's own.
        const acme = "acme-desk://attest";
        expect((yield* answer({ callback: acme }))[0]).toBe(403);
        const hostile = [
          "https://attest",
          "javascript://attest",
          "Acme-Desk://attest",
          "acme-desk://user@attest",
          "acme-desk://attest/more",
          "acme-desk://attest?a=b",
          "acme-desk://attest#a",
          "acme-desk;https://attest",
        ];
        env.CALLBACKS = JSON.stringify([acme, ...hostile]);
        for (const callback of hostile)
          expect((yield* answer({ callback }))[0], callback).toBe(403);
        expect((yield* answer({ callback: "acme-desk2://attest" }))[0]).toBe(403);
        const acmeUrl = yield* Effect.promise(() => makeUrl({ callback: acme }));
        const acmePage = yield* request(access, undefined, acmeUrl);
        expect(acmePage.headers.get("content-security-policy")).toContain(
          "form-action 'self' acme-desk:;",
        );
        const acmeHtml = yield* Effect.promise(() => acmePage.text());
        expect(acmeHtml).toContain("Continue in the app");
        const acmeResult = yield* request(
          { ...headers, cookie: acmePage.headers.get("set-cookie")!.split(";")[0]! },
          "csrf=" + acmeHtml.match(/name="csrf" value="([^"]+)"/u)![1],
          acmeUrl,
        );
        expect(acmeResult.headers.get("location")).toMatch(/^acme-desk:\/\/attest#emailJwt=/u);
        const zPage = yield* request(
          access,
          undefined,
          yield* Effect.promise(() => makeUrl({ callback: "z3://attest" })),
        );
        expect(zPage.headers.get("content-security-policy")).toContain("form-action 'self' z3:;");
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

        // Someone who is not listed reads what a request without an assertion does, and a list
        // that cannot be read, or holds more than addresses, lets nobody through.
        const unlisted = {
          "Cf-Access-Jwt-Assertion": yield* Effect.promise(() =>
            signAccess("app", "other@example.com"),
          ),
        };
        expect(yield* answer({}, unlisted)).toEqual(yield* answer({}, {}));
        for (const group of [
          () => new Response(null, { status: 500 }),
          () => Response.json(groupOf()),
          () =>
            Response.json({
              success: true,
              result: { include: [{ email_domain: { domain: "example.com" } }] },
            }),
          () =>
            Response.json({
              success: true,
              result: { ...groupOf("a+b@example.com").result, exclude: [{ everyone: {} }] },
            }),
          () =>
            Response.json({
              success: true,
              result: { include: [{ email: { email: "a+b@example.com" }, geo: {} }] },
            }),
          () =>
            Response.json({
              success: true,
              result: { include: [{ email: { email: "a+b@example.com", except: "work" } }] },
            }),
          () =>
            Response.json({
              ...groupOf("a+b@example.com"),
              result_info: { page: 1, per_page: 1, count: 1, total_count: 2 },
            }),
        ]) {
          accessApp.setList(group);
          const listed = yield* answer({});
          expect(listed[0]).toBe(503);
          expect(yield* answer({}, unlisted)).toEqual(listed);
        }
        accessApp.setList(() => Response.json(groupOf("a+b@example.com")));
        expect((yield* answer({}))[0]).toBe(200);
        accessApp.certs.current = async () => new Response(null, { status: 502 });
        expect((yield* answer({}))[0]).toBe(503);
      } finally {
        accessApp.fetch.mockRestore();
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

it.effect("gives a listed device a pass it renews until its address leaves the list", () =>
  Effect.gen(function* () {
    const env = makeEnv();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
    const access = yield* Effect.promise(() => makeAccess(env));
    try {
      yield* Effect.promise(async () => {
        const newDevice = async () => {
          const pair = await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign"],
          );
          const { x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
          const jwk = { kty: "EC", crv: "P-256", x: x!, y: y! } as const;
          return {
            jkt: computeDpopJwkThumbprint(jwk),
            proof: async (method: string, path: string, token: string, iat: number) => {
              const input =
                encoded({ typ: "dpop+jwt", alg: "ES256", jwk }) +
                "." +
                encoded({
                  htm: method,
                  htu: env.ATTESTER_ORIGIN + path,
                  jti: `${method}:${path}:${iat}:${token}`,
                  iat,
                  ath: computeDpopAccessTokenHash(token),
                });
              const sig = await crypto.subtle.sign(
                { name: "ECDSA", hash: "SHA-256" },
                pair.privateKey,
                Buffer.from(input),
              );
              return input + "." + Buffer.from(sig).toString("base64url");
            },
          };
        };
        const device = await newDevice();
        const nonce = "n".repeat(43);
        const send = (url: URL, init?: RequestInit) => worker.fetch(new Request(url, init), env);
        const confirm = async (url: URL) => {
          const headers = { "Cf-Access-Jwt-Assertion": await access.sign("app") };
          const page = await send(url, { headers });
          if (page.status !== 200) return page;
          const csrf = (await page.text()).match(/name="csrf" value="([^"]+)"/u)![1];
          return send(url, {
            method: "POST",
            headers: {
              ...headers,
              cookie: page.headers.get("set-cookie")!.split(";")[0]!,
              origin: env.ATTESTER_ORIGIN,
              "content-type": "application/x-www-form-urlencoded",
            },
            body: "csrf=" + csrf,
          });
        };
        const resultOf = (response: Response) => {
          expect(response.status).toBe(303);
          const target = new URL(response.headers.get("location")!);
          const result = new URLSearchParams(target.hash.slice(1));
          target.hash = "";
          return {
            callback: target.href,
            nonce: result.get("nonce"),
            pass: result.get("pass")!,
            renewal: result.get("renewal")!,
          };
        };
        const { spki } = (await (await send(new URL("/keys", env.ATTESTER_ORIGIN))).json()) as {
          spki: string;
        };
        const pinned = betaPassIssuer(env.ATTESTER_ORIGIN, pemOf(spki))!;

        const passUrl = (request: string, proof?: string) => {
          const url = new URL("/pass", env.ATTESTER_ORIGIN);
          url.searchParams.set("req", request);
          if (proof !== undefined) url.searchParams.set("proof", proof);
          return url;
        };
        const asked = encodeBetaPassRequest({ nonce, device: "Laptop", nowEpochSeconds: now });
        const proof = await device.proof("GET", "/pass", asked, now);
        const signedIn = resultOf(await confirm(passUrl(asked, proof)));
        expect(signedIn).toMatchObject({ callback: "z3://attest", nonce });
        expect(signedIn.renewal).not.toContain("example");
        const claims = readBetaPass(pinned, signedIn.pass, now)!;
        expect(claims).toEqual({
          iss: env.ATTESTER_ORIGIN,
          aud: "z3-commons",
          cnf: { jkt: device.jkt },
          iat: now,
          exp: now + 72 * 3600,
        });
        expect(readBetaPass(pinned, signedIn.pass, now + 72 * 3600)).toBeUndefined();
        const otherIssuer = betaPassIssuer("https://other.example.com", pemOf(spki))!;
        expect(readBetaPass(otherIssuer, signedIn.pass, now)).toBeUndefined();

        // The device's signature covers every field it asked with.
        const altered = encodeBetaPassRequest({ nonce, device: "Phone", nowEpochSeconds: now });
        expect((await confirm(passUrl(altered, proof))).status).toBe(403);

        // Another app's own request, which that build signs with its own address.
        const acme = "acme-desk://attest";
        const asAcme = Buffer.from(
          Buffer.from(asked, "base64url").toString().replace("z3://attest", acme),
        ).toString("base64url");
        const acmeUrl = passUrl(asAcme, await device.proof("GET", "/pass", asAcme, now));
        expect((await confirm(acmeUrl)).status).toBe(403);
        env.CALLBACKS = JSON.stringify([acme]);
        expect(resultOf(await confirm(acmeUrl)).callback).toBe(acme);
        delete env.CALLBACKS;

        // A page signs in through the environment that serves it, for that environment alone.
        const environmentKey = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
          "sign",
          "verify",
        ]);
        const envKey = new Uint8Array(
          await crypto.subtle.exportKey("spki", environmentKey.publicKey),
        );
        const pageUrl = async (callback: string, typ = BETA_PASS_REQUEST_TYP) => {
          const input =
            encoded({ alg: "EdDSA", typ }) +
            "." +
            encoded({
              aud: env.ATTESTER_ORIGIN,
              envId: "env",
              envKey: Buffer.from(envKey).toString("base64url"),
              origin: "https://work.example.com",
              callback,
              nonce,
              jkt: device.jkt,
              device: "Browser",
              iat: now,
              exp: now + 300,
            });
          const sig = await crypto.subtle.sign(
            { name: "Ed25519" },
            environmentKey.privateKey,
            Buffer.from(input),
          );
          return passUrl(input + "." + Buffer.from(sig).toString("base64url"));
        };
        const own = "https://work.example.com/pair";
        const page = resultOf(await confirm(await pageUrl(own)));
        for (const url of [
          await pageUrl("z3://attest"),
          await pageUrl("https://other.example.com/pair"),
          await pageUrl(own, EMAIL_ATTESTATION_REQUEST_TYP),
        ])
          expect((await confirm(url)).status).toBe(403);
        const keyThumbprint = Buffer.from(await crypto.subtle.digest("SHA-256", envKey)).toString(
          "base64url",
        );
        const isForPage = (token: string, at: number, environment = { id: "env", keyThumbprint }) =>
          isBetaPassFor(readBetaPass(pinned, token, at)!, environment);
        expect(isForPage(page.pass, now)).toBe(true);
        expect(isForPage(page.pass, now, { id: "sibling", keyThumbprint })).toBe(false);
        expect(isForPage(page.pass, now, { id: "env", keyThumbprint: "other" })).toBe(false);

        let at = now;
        const post = async (path: string, token: string, from = device, iat = at) => {
          const response = await send(new URL(path, env.ATTESTER_ORIGIN), {
            method: "POST",
            headers: { dpop: await from.proof("POST", path, token, iat) },
            body: JSON.stringify({ token }),
          });
          return [response.status, (await response.json()) as Record<string, string>] as const;
        };
        at = now + 29 * 86400;
        clock.mockReturnValue(at * 1000);
        // The two kinds of token are sealed with one key, and neither passes for the other.
        const other = new Request(new URL("/check", env.ATTESTER_ORIGIN), {
          method: "POST",
          body: JSON.stringify({ token: page.renewal }),
        });
        expect((await worker.fetch(other, env)).status).toBe(401);
        const [status, renewed] = await post("/renew", page.renewal);
        expect(status).toBe(200);
        expect(isForPage(renewed.pass!, at)).toBe(true);
        const refused = [403, { error: "refused" }];
        expect(await post("/renew", page.renewal, await newDevice())).toEqual(refused);
        expect(await post("/renew", page.renewal + "A")).toEqual(refused);
        expect(await post("/renew", page.renewal, device, at - 3600)).toEqual([
          401,
          { error: "invalid_proof" },
        ]);

        // The signing seed never encrypts, however it is spelled, and nobody is signed out for it.
        const renewalKey = env.RENEWAL_KEY!;
        for (const same of [env.ATTESTER_SEED, env.ATTESTER_SEED + "="]) {
          env.RENEWAL_KEY = same;
          expect(await post("/renew", renewed.renewal!)).toEqual([503, { error: "unavailable" }]);
          expect((await confirm(passUrl(asked, proof))).status).toBe(403);
        }
        env.RENEWAL_KEY = renewalKey;

        // An unread list signs nobody out. Leaving it does, in the same words as a lapsed token.
        access.setList(() => new Response(null, { status: 500 }));
        expect(await post("/renew", renewed.renewal!)).toEqual([503, { error: "unavailable" }]);
        access.setList(() => Response.json(groupOf("other@example.com")));
        expect(await post("/renew", renewed.renewal!)).toEqual(refused);
        access.setList(() => Response.json(groupOf("A+B@example.com")));

        // Unused for 30 days, and in the end after 90, a device signs in again.
        at = now + 31 * 86400;
        clock.mockReturnValue(at * 1000);
        expect(await post("/renew", page.renewal)).toEqual(refused);
        let current = renewed.renewal!;
        for (const day of [58, 87]) {
          at = now + day * 86400;
          clock.mockReturnValue(at * 1000);
          current = (await post("/renew", current))[1].renewal!;
        }
        at = now + 90 * 86400;
        clock.mockReturnValue(at * 1000);
        expect(await post("/renew", current)).toEqual(refused);

        const code = "reviewer-code-of-many-characters";
        expect(await post("/reviewer", code)).toEqual(refused);
        env.REVIEWER_CODE_HASH = computeDpopAccessTokenHash(code);
        env.REVIEWER_CODE_EXPIRES = DateTime.formatIso(DateTime.makeUnsafe((at + 86400) * 1000));
        const [, reviewer] = await post("/reviewer", code);
        expect(reviewer.renewal).toBeUndefined();
        const appOnly = readBetaPass(pinned, reviewer.pass!, at)!;
        expect(appOnly.aud).toBe("z3-app");
        expect(isBetaPassFor(appOnly, { id: "env", keyThumbprint })).toBe(false);
        expect(await post("/reviewer", code + "x")).toEqual(refused);
        // A streamed body names no length.
        const long = new Request(new URL("/reviewer", env.ATTESTER_ORIGIN), {
          method: "POST",
          headers: { dpop: await device.proof("POST", "/reviewer", code, at + 1) },
          body: new Blob([JSON.stringify({ token: code }), " ".repeat(4096)]).stream(),
          duplex: "half",
        } as RequestInit);
        expect((await worker.fetch(long, env)).status).toBe(403);
        at += 86400;
        clock.mockReturnValue(at * 1000);
        expect(await post("/reviewer", code)).toEqual(refused);
      });
    } finally {
      access.fetch.mockRestore();
      clock.mockRestore();
    }
  }),
);

const CLIENT = "https://commons.example.com";
const VERIFIER = "v".repeat(43);
const sha256 = async (value: string) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(value))).toString("base64url");
const makeProvider = async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const env = {
    ...makeEnv(),
    OIDC_SIGNING_KEY: Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString(
      "base64url",
    ),
    OIDC_CODE_KEY: Buffer.alloc(32, 5).toString("base64url"),
  } as ReturnType<typeof makeEnv>;
  const access = await makeAccess(env);
  const send = (path: string, init?: RequestInit) =>
    worker.fetch(new Request(new URL(path, env.ATTESTER_ORIGIN), init), env);
  const asked = {
    response_type: "code",
    client_id: CLIENT,
    redirect_uri: `${CLIENT}/sign-in`,
    scope: "openid email",
    state: "a state.with & signs",
    nonce: "n".repeat(43),
    code_challenge: await sha256(VERIFIER),
    code_challenge_method: "S256",
  };
  const pathOf = (params: Record<string, string> | URLSearchParams) =>
    `/authorize?${new URLSearchParams(params)}`;
  const open = async (path: string, email?: string) =>
    send(path, { headers: { "Cf-Access-Jwt-Assertion": await access.sign("app", email) } });
  /** Opens the page and answers on it, in one browser. */
  const answer = async (
    path: string,
    choice = "confirm",
    change: { headers?: Record<string, string>; email?: string } = {},
  ) => {
    const page = await open(path, change.email);
    expect(page.status).toBe(200);
    const csrf = (await page.text()).match(/name="csrf" value="([^"]+)"/u)![1]!;
    return send(path, {
      method: "POST",
      headers: {
        "Cf-Access-Jwt-Assertion": await access.sign("app", change.email),
        cookie: page.headers.get("set-cookie")!.split(";")[0]!,
        origin: env.ATTESTER_ORIGIN,
        "content-type": "application/x-www-form-urlencoded",
        ...change.headers,
      },
      body: new URLSearchParams({ csrf, answer: choice }).toString(),
    });
  };
  const codeOf = (response: Response) => {
    expect(response.status).toBe(303);
    return new URL(response.headers.get("location")!).searchParams.get("code")!;
  };
  const exchange = (code: string) => ({
    grant_type: "authorization_code",
    code,
    client_id: CLIENT,
    redirect_uri: `${CLIENT}/sign-in`,
    code_verifier: VERIFIER,
  });
  const token = async (form: Record<string, string> | URLSearchParams) => {
    const response = await send("/token", { method: "POST", body: new URLSearchParams(form) });
    expect(response.headers.get("cache-control")).toBe("no-store");
    return [response.status, (await response.json()) as Record<string, unknown>] as const;
  };
  return { env, access, send, asked, pathOf, open, answer, codeOf, exchange, token };
};
const partOf = (jwt: unknown, index: number) =>
  JSON.parse(Buffer.from(String(jwt).split(".")[index]!, "base64url").toString()) as Record<
    string,
    unknown
  >;

it.effect("signs someone in for the server's own client, from the address to the account", () =>
  Effect.gen(function* () {
    const provider = yield* Effect.promise(makeProvider);
    const { env, answer, codeOf } = provider;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
    yield* TestClock.setTime(now * 1000);
    const signIn = Effect.fnUntraced(function* (clientId: string, email?: string) {
      const authorizer = yield* makeAuthorizer(
        { issuer: env.ATTESTER_ORIGIN, clientId },
        undefined,
      );
      const redirectUri = `${clientId}/sign-in`;
      const [nonce, state] = ["a nonce", "payload.signature"];
      const challenge = yield* Effect.promise(() => sha256(VERIFIER));
      const url = new URL(
        yield* authorizer.authorizationUrl({ redirectUri, state, nonce, challenge }),
      );
      expect(url.origin).toBe(env.ATTESTER_ORIGIN);
      const response = yield* Effect.promise(() =>
        answer(url.pathname + url.search, "confirm", email === undefined ? {} : { email }),
      );
      const target = new URL(response.headers.get("location")!);
      expect(target.origin + target.pathname).toBe(redirectUri);
      expect(target.searchParams.get("state")).toBe(state);
      const input = { code: codeOf(response), redirectUri, nonce, verifier: VERIFIER };
      return { authorizer, input, account: yield* authorizer.redeem(input) };
    });
    yield* Effect.gen(function* () {
      const { authorizer, input, account } = yield* signIn(CLIENT);
      expect(account).toEqual({
        issuer: env.ATTESTER_ORIGIN,
        subject: `email:${yield* Effect.promise(() => sha256("a+b@example.com"))}`,
        email: { verified: "a+b@example.com" },
        tokenEndsAt: (now + 300) * 1000,
      });
      // The same person at another commons, and however Access spells the address.
      const other = yield* signIn("https://box.tail1234.ts.net:8443", "a+b@EXAMPLE.com");
      expect(other.account.subject).toBe(account.subject);
      for (const change of [{ verifier: "w".repeat(43) }, { code: "x" }]) {
        const error = yield* Effect.flip(authorizer.redeem({ ...input, ...change }));
        expect(error.reason).toBe("expired");
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.fresh(FetchHttpClient.layer).pipe(
          Layer.provideMerge(
            Layer.succeed(FetchHttpClient.Fetch, (input, init) =>
              worker.fetch(new Request(input, init), env),
            ),
          ),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          provider.access.fetch.mockRestore();
          clock.mockRestore();
        }),
      ),
    );
  }),
);

it("describes the provider, and is unavailable without its secrets while the rest goes on", async () => {
  const { access, env, send, open, asked, pathOf, token, exchange } = await makeProvider();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
  try {
    const issuer = env.ATTESTER_ORIGIN;
    const discovery = await send("/.well-known/openid-configuration");
    expect(await discovery.json()).toMatchObject({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    });
    const { keys } = (await (await send("/jwks")).json()) as { keys: Record<string, string>[] };
    const { crv, kty, x, y } = keys[0]!;
    expect(keys).toEqual([
      {
        crv,
        kty,
        x,
        y,
        alg: "ES256",
        use: "sig",
        kid: await sha256(JSON.stringify({ crv, kty, x, y })),
      },
    ]);
    expect((await send("/token")).status).toBe(405);
    expect((await send("/jwks", { method: "POST" })).status).toBe(405);

    const { OIDC_SIGNING_KEY, OIDC_CODE_KEY } = env;
    for (const wrong of [
      { OIDC_SIGNING_KEY: undefined },
      { OIDC_CODE_KEY: undefined },
      { OIDC_SIGNING_KEY: "AAAA" },
      { OIDC_CODE_KEY: "AAAA" },
      // One secret for two things.
      { OIDC_CODE_KEY: env.RENEWAL_KEY },
      { OIDC_CODE_KEY: `${env.ATTESTER_SEED}=` },
    ]) {
      Object.assign(env, { OIDC_SIGNING_KEY, OIDC_CODE_KEY }, wrong);
      for (const path of ["/.well-known/openid-configuration", "/jwks"]) {
        const response = await send(path);
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: "temporarily_unavailable" });
      }
      expect((await token(exchange("x")))[0]).toBe(503);
      expect((await open(pathOf(asked))).status).toBe(503);
      expect((await send("/keys")).status).toBe(200);
      const body = JSON.stringify({ token: "none" });
      expect((await send("/check", { method: "POST", body })).status).toBe(401);
    }
  } finally {
    access.fetch.mockRestore();
    clock.mockRestore();
  }
});

it("shows a page and never a redirect for a request that is not exactly right", async () => {
  const { access, env, send, open, asked, pathOf, answer } = await makeProvider();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
  const refused = async (path: string, status = 403, email?: string) => {
    const response = await open(path, email);
    expect([response.status, response.headers.get("location")], path).toEqual([status, null]);
    expect(response.headers.has("set-cookie"), path).toBe(false);
  };
  try {
    const page = await open(pathOf(asked));
    const html = await page.text();
    expect(html).toContain(`<b>${CLIENT}</b>`);
    expect(html).toContain("<b>a+b@example.com</b>");
    // Ends the session at Access, which then leads back to this request.
    const other = new URL(
      /<a href="([^"]+)">/u.exec(html)![1]!.replaceAll("&amp;", "&"),
      "https://any.example.com",
    );
    expect(other.pathname).toBe("/cdn-cgi/access/logout");
    expect(new URL(other.searchParams.get("returnTo")!).search).toBe(
      new URL(pathOf(asked), "https://any.example.com").search,
    );
    // Chrome would stop the last hop, into an app that this does not know.
    const policy = page.headers.get("content-security-policy")!;
    expect(policy).not.toContain("form-action");
    for (const rest of ["default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'"])
      expect(policy).toContain(rest);

    const clientOf = (client_id: string) => ({ client_id, redirect_uri: `${client_id}/sign-in` });
    for (const change of [
      ...[
        "http://commons.example.com",
        "https://commons.example.com/",
        "https://commons.example.com:443",
        "https://Commons.example.com",
        "https://me@commons.example.com",
        "https://commons.example.com/path",
        "https://commons.example.com?a",
        "https://commons.example.com#a",
        "https://bücher.example",
        " https://commons.example.com",
        "https:commons.example.com",
        "z3://attest",
        "javascript:alert(1)//",
        "null",
        env.ATTESTER_ORIGIN,
      ].map(clientOf),
      { redirect_uri: `${CLIENT}/sign-in/` },
      { redirect_uri: `${CLIENT}/sign-in?a=b` },
      { redirect_uri: `${CLIENT}/pair` },
      { redirect_uri: "https://other.example.com/sign-in" },
      { redirect_uri: "z3://attest" },
      { response_type: "token" },
      { response_type: "code id_token" },
      { response_mode: "fragment" },
      { scope: "email" },
      { code_challenge_method: "plain" },
      { code_challenge: "short" },
      { code_challenge: `${"a".repeat(42)}=` },
      { prompt: "none" },
      { prompt: "login none" },
      { request: "x" },
      { request_uri: "https://other.example.com/request" },
    ])
      await refused(pathOf({ ...asked, ...change }));
    for (const name of Object.keys(asked)) {
      const missing = new URLSearchParams(asked);
      missing.delete(name);
      await refused(pathOf(missing));
      await refused(pathOf({ ...asked, [name]: "" }));
      const repeated = new URLSearchParams(asked);
      repeated.append(name, repeated.get(name)!);
      await refused(pathOf(repeated));
    }
    await refused(`${pathOf(asked)}&other=1&other=2`);
    expect((await open(pathOf({ ...asked, prompt: "login", other: "1" }))).status).toBe(200);

    // Nobody without an assertion, off the list, or whose address reads as somebody else's.
    expect((await send(pathOf(asked))).status).toBe(403);
    await refused(pathOf(asked), 403, "other@example.com");
    access.setList(() => Response.json(groupOf("kim@example.com", "a+b@example.com")));
    expect((await open(pathOf(asked), "KIM@example.com")).status).toBe(200);
    for (const alike of ["Kim@example.com", "kim​@example.com", "kım@example.com", "kim"])
      await refused(pathOf(asked), 403, alike);

    // Cancelling has the same protection as confirming.
    for (const choice of ["confirm", "cancel"]) {
      for (const headers of [
        { origin: "https://other.example.com" },
        { origin: "null" },
        { cookie: "" },
        { cookie: `__Host-z3-confirm=${"a".repeat(43)}` },
        { "content-type": "text/plain" },
      ]) {
        const response = await answer(pathOf(asked), choice, { headers });
        expect([response.status, response.headers.get("location")]).toEqual([403, null]);
      }
    }
    expect((await answer(pathOf(asked), "other")).status).toBe(403);
    const cancelled = await answer(pathOf(asked), "cancel");
    expect(cancelled.status).toBe(303);
    const target = new URL(cancelled.headers.get("location")!);
    expect(target.origin + target.pathname).toBe(asked.redirect_uri);
    expect(Object.fromEntries(target.searchParams)).toEqual({
      error: "access_denied",
      state: asked.state,
    });

    access.setList(() => new Response(null, { status: 500 }));
    await refused(pathOf(asked), 503);
  } finally {
    access.fetch.mockRestore();
    clock.mockRestore();
  }
});

it("gives an ID token for a code only once everything fits, for a minute", async () => {
  const provider = await makeProvider();
  const { access, env, send, asked, pathOf, answer, codeOf, exchange, token } = provider;
  const clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
  const at = (seconds: number) => clock.mockReturnValue((now + seconds) * 1000);
  const invalid = [400, { error: "invalid_grant" }];
  try {
    const good = exchange(codeOf(await answer(pathOf(asked))));
    expect(good.code).not.toContain("example");
    const [status, tokens] = await token(good);
    expect(status).toBe(200);
    expect(tokens).toEqual({
      access_token: expect.any(String),
      token_type: "Bearer",
      expires_in: 300,
      id_token: expect.any(String),
    });
    expect(partOf(tokens.id_token, 0)).toMatchObject({ alg: "ES256", kid: expect.any(String) });
    expect(partOf(tokens.id_token, 1)).toEqual({
      iss: env.ATTESTER_ORIGIN,
      aud: CLIENT,
      sub: `email:${await sha256("a+b@example.com")}`,
      nonce: asked.nonce,
      email: "a+b@example.com",
      email_verified: true,
      iat: now,
      exp: now + 300,
    });
    at(59);
    expect((await token(good))[0]).toBe(200);
    at(60);
    expect(await token(good)).toEqual(invalid);
    at(0);

    const other = "https://other.example.com";
    for (const change of [
      { client_id: other },
      { redirect_uri: `${other}/sign-in` },
      { client_id: other, redirect_uri: `${other}/sign-in` },
      { code_verifier: "w".repeat(43) },
      { code_verifier: asked.code_challenge },
      { code: `${good.code.slice(0, -4)}AAAA` },
      { code: `${good.code}.x` },
      { code: "x" },
    ])
      expect(await token({ ...good, ...change })).toEqual(invalid);
    // A verifier has at least 43 characters, whatever its hash is.
    const short = { ...asked, code_challenge: await sha256("short") };
    const code = codeOf(await answer(pathOf(short)));
    expect(await token({ ...exchange(code), code_verifier: "short" })).toEqual(invalid);

    const malformed = [400, { error: "invalid_request" }];
    for (const name of Object.keys(good)) {
      const missing = new URLSearchParams(good);
      missing.delete(name);
      expect(await token(missing)).toEqual(malformed);
      const repeated = new URLSearchParams(good);
      repeated.append(name, repeated.get(name)!);
      expect(await token(repeated)).toEqual(malformed);
    }
    expect(await token({ ...good, padding: "a".repeat(8192) })).toEqual(malformed);
    expect(await token({ ...good, grant_type: "refresh_token" })).toEqual([
      400,
      { error: "unsupported_grant_type" },
    ]);

    // What is sealed for one purpose opens for no other, even where the keys were the same.
    expect(
      (await send("/check", { method: "POST", body: JSON.stringify({ token: good.code }) })).status,
    ).toBe(401);
    const sealed = async (key: string, purpose: string) => {
      const raw = Buffer.from(key, "base64url");
      const kid = Buffer.from(await crypto.subtle.digest("SHA-256", raw))
        .toString("base64url")
        .slice(0, 8);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const content = {
        client: CLIENT,
        redirect: asked.redirect_uri,
        challenge: asked.code_challenge,
        nonce: asked.nonce,
        sub: "email:x",
        email: "a+b@example.com",
        exp: now + 60,
      };
      const body = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: Buffer.from(`${purpose}.${kid}`) },
        await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]),
        Buffer.from(JSON.stringify(content)),
      );
      return [
        kid,
        Buffer.from(iv).toString("base64url"),
        Buffer.from(body).toString("base64url"),
      ].join(".");
    };
    const own = env.OIDC_CODE_KEY!;
    expect((await token({ ...good, code: await sealed(own, "z3-sign-in-code") }))[0]).toBe(200);
    for (const [key, purpose] of [
      [own, "z3-beta-renewal"],
      [own, "z3-email-check"],
      [env.RENEWAL_KEY!, "z3-sign-in-code"],
    ] as const)
      expect(await token({ ...good, code: await sealed(key, purpose) })).toEqual(invalid);

    env.OIDC_CODE_KEY = Buffer.alloc(32, 6).toString("base64url");
    expect(await token(good)).toEqual(invalid);
  } finally {
    access.fetch.mockRestore();
    clock.mockRestore();
  }
});
