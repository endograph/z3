import { expect, it, onTestFinished, vi } from "@effect/vitest";
import {
  BETA_PASS_HEADER,
  BETA_PASS_PATH,
  BETA_PASS_PROOF_HEADER,
  BETA_PASS_TYP,
  BETA_SIGN_IN_PATH,
  betaPassIssuer,
  readBetaPass,
  verifyBetaPassRequest,
} from "@t3tools/shared/betaPass";
import { DpopPublicJwk, verifyDpopProof } from "@t3tools/shared/dpop";
import { memberPqcSigner } from "@t3tools/shared/memberPqc";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { makeBetaPass, type BetaPassOptions } from "./betaPass.ts";
import { makeBetaSignIn } from "./betaSignIn.ts";
import * as DpopProof from "./relay/dpopProof.ts";
import { ManagedRelayDpopSigner } from "./relay/managedRelay.ts";

const issuer = "https://auth.example.com";
const commons = "https://box.example.com";
const HOUR = 3600_000;
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const segment = (value: unknown) => Buffer.from(encodeJson(value)).toString("base64url");
const key = memberPqcSigner(Buffer.alloc(32, 3).toString("base64url"));
const publicKeys = `-----BEGIN PUBLIC KEY-----\n${Buffer.from(key.spki).toString("base64")}\n-----END PUBLIC KEY-----`;
const pinned = betaPassIssuer(issuer, publicKeys)!;

const decodePublicJwk = Schema.decodeUnknownEffect(DpopPublicJwk);

const layerSigner = DpopProof.layerSigner({
  keyStore: "indexed-db",
  loadOrCreateKey: Effect.gen(function* () {
    const signature = yield* Signature.Signature;
    const pair = yield* Effect.promise(
      () =>
        crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
          "sign",
          "verify",
        ]) as Promise<CryptoKeyPair>,
    );
    const publicJwk = yield* Effect.promise(() =>
      crypto.subtle.exportKey("jwk", pair.publicKey),
    ).pipe(Effect.flatMap(decodePublicJwk));
    const privateKey = yield* Signature.privateKeyFromCryptoKey(
      Signature.ecdsaP256,
      pair.privateKey,
    );
    return {
      publicJwk,
      sign: (data) => signature.sign(privateKey, data).pipe(Effect.orDie),
    } satisfies DpopProof.DpopProofKey;
  }),
}).pipe(
  Layer.provide(Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto)),
  Layer.provide(SecureRandom.layerWebCrypto),
);
// oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- The module under test is promises, and signs like this too.
const runLive = Effect.runPromiseWith(Context.empty());

const setUp = async (
  signer: ManagedRelayDpopSigner["Service"],
  overrides: Partial<BetaPassOptions> = {},
) => {
  let now = 1_800_000_000_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());
  const seconds = () => Math.floor(now / 1000);

  const issue = async (jkt: string, aud = "z3-commons", exp = seconds() + 72 * 3600) => {
    const digest = await crypto.subtle.digest("SHA-256", Buffer.from(encodeJson(key.jwk)));
    const kid = Buffer.from(digest).toString("base64url");
    const claims = { iss: issuer, aud, cnf: { jkt }, iat: seconds(), exp };
    const body = `${segment({ alg: "ML-DSA-65", kid, typ: BETA_PASS_TYP })}.${segment(claims)}`;
    return `${body}.${key.sign(new TextEncoder().encode(body))}`;
  };
  let renewals: () => Response | undefined = () => undefined;
  const seen: Array<{ path: string; hasPass: boolean; status: number }> = [];
  const spent = new Set<string>();
  const admitted = new Map<string, number>();
  /** Accepts each proof once, as an environment does. */
  const thumbprintOf = (request: Request, proof: string | null, accessToken?: string) => {
    const { method, url } = request;
    const checked = verifyDpopProof({
      proof,
      method,
      url,
      nowEpochSeconds: seconds(),
      ...(accessToken === undefined ? {} : { expectedAccessToken: accessToken }),
    });
    if (!checked.ok || spent.has(proof!)) return undefined;
    spent.add(proof!);
    return checked.thumbprint;
  };
  const passUntil = (request: Request) => {
    const token = request.headers.get(BETA_PASS_HEADER) ?? "";
    const claims = readBetaPass(pinned, token, seconds());
    const shownBy = thumbprintOf(request, request.headers.get(BETA_PASS_PROOF_HEADER), token);
    return claims !== undefined && shownBy === claims.cnf.jkt ? claims.exp * 1000 : undefined;
  };
  const askForPass = () =>
    Response.json({ credentialFailureReason: "beta_pass_required" }, { status: 401 });

  const answer = async (request: Request): Promise<Response> => {
    const { origin, pathname } = new URL(request.url);
    const dpop = request.headers.get("dpop");
    if (origin === issuer) {
      const { token } = (await request.json()) as { token: string };
      const jkt = thumbprintOf(request, dpop, token);
      if (jkt === undefined) return Response.json({ error: "invalid_proof" }, { status: 401 });
      if (pathname === "/reviewer")
        return Response.json({ pass: await issue(jkt, "z3-app", seconds() + 30 * 86400) });
      return renewals() ?? Response.json({ pass: await issue(jkt), renewal: `${token}+` });
    }
    if (origin !== commons) return Response.json({ ok: true });
    if (pathname === BETA_SIGN_IN_PATH)
      return Response.json({ url: `${issuer}/pass?req=signed-by-the-environment` });
    if (pathname === "/oauth/token") {
      const until = passUntil(request);
      if (until === undefined) return askForPass();
      return Response.json({ access_token: "token", isNewProof: !!thumbprintOf(request, dpop) });
    }
    const session = request.headers.get("authorization")?.slice("DPoP ".length) ?? "";
    if (thumbprintOf(request, dpop, session) === undefined)
      return Response.json({ reason: "invalid_credential" }, { status: 401 });
    if (pathname === BETA_PASS_PATH) {
      const until = passUntil(request);
      if (until === undefined) return askForPass();
      admitted.set(session, until);
      return new Response(null, { status: 204 });
    }
    return (admitted.get(session) ?? 0) > now ? Response.json({ ok: true }) : askForPass();
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const response = await answer(request.clone());
    seen.push({
      path: new URL(request.url).pathname,
      hasPass: request.headers.has(BETA_PASS_HEADER),
      status: response.status,
    });
    return response;
  };

  let saved: string | undefined;
  const opened: string[] = [];
  const options: BetaPassOptions = {
    issuer,
    publicKeys,
    storage: {
      read: async () => saved,
      write: async (value) => {
        saved = value;
      },
    },
    signer: async () => signer,
    random: () => crypto.getRandomValues(new Uint8Array(32)),
    device: "Laptop",
    open: (url) => opened.push(url),
    fetch,
    ...overrides,
  };
  const jkt = await runLive(signer.thumbprint);
  /** Opens a sign-in and returns the callback its confirmation leads to. */
  const confirm = async (betaPass: ReturnType<typeof makeBetaPass>, pass?: string) => {
    expect(await betaPass.signIn()).toBe(true);
    const url = new URL(opened.at(-1)!);
    const request = verifyBetaPassRequest({
      issuer,
      request: url.searchParams.get("req")!,
      proof: url.searchParams.get("proof")!,
      nowEpochSeconds: seconds(),
    });
    expect(request).toMatchObject({ callback: "z3://attest", device: "Laptop", jkt });
    const nonce = request!.nonce;
    return `z3://attest#${new URLSearchParams({ pass: pass ?? (await issue(jkt)), renewal: "renewal", nonce }).toString()}`;
  };
  return {
    options,
    seconds,
    opened,
    seen,
    jkt,
    issue,
    confirm,
    stored: () => saved ?? "",
    pass: (ms: number) => void (now += ms),
    answerRenewals: (next: typeof renewals) => void (renewals = next),
    dpopFetch: async (betaPass: ReturnType<typeof makeBetaPass>, path: string, token?: string) => {
      const url = commons + path;
      const input = { method: "POST", url, ...(token === undefined ? {} : { accessToken: token }) };
      const dpop = await runLive(signer.createProof({ ...input, method: "POST" }));
      const headers = { dpop, ...(token === undefined ? {} : { authorization: `DPoP ${token}` }) };
      return betaPass.fetch(url, { method: "POST", headers, body: "{}" });
    },
  };
};

const withSigner = (run: (signer: ManagedRelayDpopSigner["Service"]) => Promise<void>) =>
  Effect.flatMap(ManagedRelayDpopSigner, (signer) => Effect.promise(() => run(signer))).pipe(
    Effect.provide(layerSigner),
  );

it.live(
  "signs in once per request, opens offline, and signs out only when the issuer refuses",
  () =>
    withSigner(async (signer) => {
      const test = await setUp(signer);
      const betaPass = makeBetaPass(test.options);
      await betaPass.refresh();
      expect(betaPass.status()).toBe("signed-out");

      // Nobody asked for this one, and the next is for another key.
      const stray = new URLSearchParams({
        pass: await test.issue(test.jkt),
        renewal: "x",
        nonce: "x",
      });
      expect(await betaPass.acceptCallback(`z3://attest#${stray.toString()}`)).toBe(false);
      const foreign = await test.confirm(betaPass, await test.issue("k".repeat(43)));
      expect(await betaPass.acceptCallback(foreign)).toBe(false);
      // A pass for one environment's page never signs an app in.
      const fromPage = await test.confirm(betaPass, await test.issue(test.jkt, "env:box"));
      expect(await betaPass.acceptCallback(fromPage)).toBe(false);
      expect(betaPass.acceptCallback("z3://attest#emailJwt=other&nonce=x")).toBeUndefined();
      expect(betaPass.status()).toBe("signed-out");

      const callback = await test.confirm(betaPass);
      expect(await betaPass.acceptCallback(callback)).toBe(true);
      expect(betaPass.status()).toBe("signed-in");
      expect(await betaPass.acceptCallback(callback)).toBe(false);
      expect(betaPass.status()).toBe("signed-in");

      test.answerRenewals(() => Response.json({ error: "unavailable" }, { status: 503 }));
      test.pass(11 * HOUR);
      await betaPass.refresh();
      expect(test.seen).toEqual([]);
      test.pass(20 * 24 * HOUR);
      const restarted = makeBetaPass(test.options);
      await restarted.refresh();
      expect(test.seen).toEqual([{ path: "/renew", hasPass: false, status: 503 }]);
      expect(restarted.status()).toBe("signed-in");

      test.answerRenewals(() => undefined);
      await restarted.refresh();
      expect(test.stored()).toContain('"renewal+"');
      test.pass(29 * 24 * HOUR);
      test.answerRenewals(() => Response.json({ error: "refused" }, { status: 403 }));
      await restarted.refresh();
      expect(restarted.status()).toBe("signed-out");
      expect(test.stored()).toBe("{}");
    }),
);

it.live("signs out after 30 days without a renewal, and gives a reviewer the app alone", () =>
  withSigner(async (signer) => {
    const test = await setUp(signer);
    const betaPass = makeBetaPass(test.options);
    await betaPass.acceptCallback(await test.confirm(betaPass));
    test.pass(30 * 24 * HOUR);
    const restarted = makeBetaPass(test.options);
    await restarted.refresh();
    expect(restarted.status()).toBe("signed-out");

    expect(await restarted.enterCode(" code ")).toBe("signed-in");
    expect(restarted.status()).toBe("reviewer");
    expect((await test.dpopFetch(restarted, "/oauth/token")).status).toBe(401);
    test.pass(30 * 24 * HOUR);
    await restarted.refresh();
    expect(restarted.status()).toBe("signed-out");
  }),
);

it.live("shows the pass only to an environment that asks, and shows a renewed one again", () =>
  withSigner(async (signer) => {
    const test = await setUp(signer);
    const betaPass = makeBetaPass(test.options);
    expect((await test.dpopFetch(betaPass, "/oauth/token")).status).toBe(401);
    await betaPass.acceptCallback(await test.confirm(betaPass));

    test.seen.length = 0;
    await betaPass.fetch("https://home.example.com/api/thing", { method: "POST", body: "{}" });
    const exchanged = await test.dpopFetch(betaPass, "/oauth/token");
    expect(await exchanged.json()).toEqual({ access_token: "token", isNewProof: true });
    expect((await test.dpopFetch(betaPass, "/api/thing", "token")).status).toBe(200);
    expect(test.seen).toEqual([
      { path: "/api/thing", hasPass: false, status: 200 },
      { path: "/oauth/token", hasPass: false, status: 401 },
      { path: "/oauth/token", hasPass: true, status: 200 },
      { path: "/api/thing", hasPass: false, status: 401 },
      { path: BETA_PASS_PATH, hasPass: true, status: 204 },
      { path: "/api/thing", hasPass: false, status: 200 },
    ]);

    test.seen.length = 0;
    test.pass(12 * HOUR);
    await betaPass.refresh();
    expect(test.seen).toEqual([
      { path: "/renew", hasPass: false, status: 200 },
      { path: BETA_PASS_PATH, hasPass: true, status: 204 },
    ]);

    // Back from a week away, the first request renews the pass itself.
    test.pass(7 * 24 * HOUR);
    expect((await test.dpopFetch(betaPass, "/api/thing", "token")).status).toBe(200);
  }),
);

it.live(
  "a page signs in through its environment, and a build without the gate changes nothing",
  () =>
    withSigner(async (signer) => {
      const test = await setUp(signer, { page: commons });
      const betaPass = makeBetaPass(test.options);
      expect(await betaPass.signIn()).toBe(true);
      expect(test.opened).toEqual([`${issuer}/pass?req=signed-by-the-environment`]);
      const nonce = /"nonce":"([^"]+)"/u.exec(test.stored())![1]!;
      const finish = async (aud: string) =>
        `${commons}/pair#${new URLSearchParams({ pass: await test.issue(test.jkt, aud), renewal: "renewal", nonce }).toString()}`;
      // The page was left and loaded again on the way back.
      const returned = makeBetaPass(test.options);
      expect(await returned.acceptCallback(await finish("env:box"))).toBe(true);
      expect(returned.status()).toBe("signed-in");

      const elsewhere = makeBetaPass({
        ...test.options,
        fetch: async () => Response.json({ url: "https://elsewhere.example.com/pass?req=x" }),
      });
      expect(await elsewhere.signIn()).toBe(false);

      const off = makeBetaPass({ ...test.options, issuer: "", publicKeys: "" });
      expect(off.status()).toBe("off");
      expect(off.fetch).toBe(test.options.fetch);
    }),
);

it.live("a slow answer or write never undoes what the person did since", () =>
  withSigner(async (signer) => {
    const test = await setUp(signer);
    type Step = "sign" | "write" | "code";
    let held: { step: Step; enter: () => void; released: Promise<void> } | undefined;
    /** Stops the app at its next such step until `release`. */
    const holdNext = (step: Step) => {
      let [enter, release] = [() => {}, () => {}];
      const entered = new Promise<void>((resolve) => (enter = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      held = { step, enter, released };
      return { entered, release };
    };
    const reach = async (step: Step) => {
      if (held?.step !== step) return;
      const { enter, released } = held;
      held = undefined;
      enter();
      await released;
    };
    const betaPass = makeBetaPass({
      ...test.options,
      signer: async () => {
        await reach("sign");
        return signer;
      },
      storage: {
        ...test.options.storage,
        write: async (value) => {
          await reach("write");
          await test.options.storage.write(value);
        },
      },
      fetch: async (input, init) => {
        const response = await test.options.fetch(input, init);
        if (String(input).endsWith("/reviewer")) await reach("code");
        return response;
      },
    });

    // A second sign-in, opened while the first one finishes, can finish too.
    const first = await test.confirm(betaPass);
    let step = holdNext("sign");
    let accepted = betaPass.acceptCallback(first);
    await step.entered;
    const second = await test.confirm(betaPass);
    step.release();
    expect(await accepted).toBe(true);

    step = holdNext("sign");
    accepted = betaPass.acceptCallback(second);
    await step.entered;
    await betaPass.signOut();
    step.release();
    expect(await accepted).toBe(false);

    step = holdNext("code");
    const code = betaPass.enterCode("code");
    await step.entered;
    await betaPass.signOut();
    step.release();
    expect(await code).toBe("unavailable");
    expect(betaPass.status()).toBe("signed-out");

    step = holdNext("write");
    const signingIn = betaPass.signIn();
    await step.entered;
    const signedOut = betaPass.signOut();
    // Lets a write that waits for nothing overtake the held one.
    await vi.waitFor(() => expect(betaPass.status()).toBe("signed-out"));
    step.release();
    await Promise.all([signingIn, signedOut]);
    expect(test.stored()).toBe("{}");

    const third = await test.confirm(betaPass);
    step = holdNext("write");
    const leaving = betaPass.signOut();
    await step.entered;
    accepted = betaPass.acceptCallback(third);
    step.release();
    await leaving;
    expect(await accepted).toBe(false);

    step = holdNext("write");
    const entering = betaPass.enterCode("code");
    await step.entered;
    const leavingAgain = betaPass.signOut();
    step.release();
    expect(await entering).toBe("unavailable");
    await leavingAgain;
    expect(betaPass.status()).toBe("signed-out");
    expect(test.stored()).toBe("{}");
  }),
);

it.live("a renewed pass that is about to end is shown without renewing again", () =>
  withSigner(async (signer) => {
    const test = await setUp(signer);
    const betaPass = makeBetaPass(test.options);
    await betaPass.acceptCallback(await test.confirm(betaPass));
    await test.dpopFetch(betaPass, "/api/thing", "token");
    test.pass(12 * HOUR);
    const pass = await test.issue(test.jkt, "z3-commons", test.seconds() + 30);
    test.answerRenewals(() => Response.json({ pass, renewal: "short" }));
    test.seen.length = 0;
    await betaPass.refresh();
    expect(test.seen.map(({ path }) => path)).toEqual(["/renew", BETA_PASS_PATH]);

    // Signed out, the app no longer has anywhere to show the next person's pass.
    await betaPass.signOut();
    test.seen.length = 0;
    await betaPass.acceptCallback(await test.confirm(betaPass));
    expect(test.seen).toEqual([]);
  }),
);

it.live("a page shows its pass only to its own commons, and each server gets its own sign-in", () =>
  withSigner(async (signer) => {
    const other = "https://other.example.com";
    const requests: Array<Request> = [];
    const askAll: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      const { pathname } = new URL(request.url);
      if (pathname.endsWith("/api/auth/session"))
        return Response.json({ authenticated: true, betaPassRequired: true });
      if (pathname === BETA_PASS_PATH) return new Response(null, { status: 204 });
      return Response.json({ reason: "beta_pass_required" }, { status: 401 });
    };
    const test = await setUp(signer);
    const native = makeBetaPass(test.options);
    await native.acceptCallback(await test.confirm(native));
    const session = JSON.parse(test.stored()) as { session: { pass: string } };
    const shownTo = () =>
      requests
        .filter((request) => request.headers.has(BETA_PASS_HEADER))
        .map((request) => [request.url, request.headers.get("authorization")]);

    const page = makeBetaPass({
      ...test.options,
      page: commons,
      storage: { ...test.options.storage, read: async () => encodeJson(session) },
      fetch: askAll,
    });
    await page.fetch(`${other}/api/thing`, { headers: { authorization: "Bearer other" } });
    await page.fetch(`${other}/oauth/token`, { method: "POST" });
    await page.fetch(`${commons}/files/api/auth/session`);
    expect(shownTo()).toEqual([]);
    await page.fetch(`${commons}/api/auth/session`);
    expect(shownTo()).toEqual([[commons + BETA_PASS_PATH, null]]);

    requests.length = 0;
    const app = makeBetaPass({ ...test.options, fetch: askAll });
    await app.fetch(`${commons}/api/thing`, { headers: { authorization: "Bearer own" } });
    await app.fetch(`${other}/api/thing`, { headers: { authorization: "Bearer other" } });
    // Asked without a sign-in, a server keeps the one it was given before.
    await app.fetch(`${commons}/api/thing`);
    await app.fetch(`${issuer}/api/thing`);
    expect(shownTo()).toEqual([
      [commons + BETA_PASS_PATH, "Bearer own"],
      [other + BETA_PASS_PATH, "Bearer other"],
      [commons + BETA_PASS_PATH, "Bearer own"],
    ]);
    // A redirect would take the pass to another server.
    await app.fetch(`${commons}/oauth/token`, { method: "POST" });
    const shown = requests.filter((request) => request.headers.has(BETA_PASS_HEADER));
    expect(shown.map((request) => request.redirect)).toEqual(Array(4).fill("error"));
  }),
);

it.live("a sign-in counts once it is saved, and a refusal at once, which is saved later", () =>
  withSigner(async (signer) => {
    const test = await setUp(signer);
    /** What becomes of the next writes, in order. Those after them succeed. */
    const writes: Array<"saved" | "lost"> = [];
    const options: BetaPassOptions = {
      ...test.options,
      storage: {
        ...test.options.storage,
        write: async (value) => {
          if (writes.shift() === "lost") throw new Error("The storage is locked.");
          await test.options.storage.write(value);
        },
      },
    };
    const restart = async () => {
      const next = makeBetaPass(options);
      await next.refresh();
      return next;
    };
    const betaPass = await restart();
    const view = makeBetaSignIn(betaPass);
    writes.push("lost");
    expect(await betaPass.signIn()).toBe(false);
    expect(test.opened).toEqual([]);

    const unsaved = await test.confirm(betaPass);
    writes.push("saved", "lost");
    await view.accept(unsaved);
    expect(view.view()).toMatchObject({ screen: "sign-in", failure: expect.any(String) });
    await view.accept(await test.confirm(betaPass));
    expect(view.view()).toMatchObject({ screen: "open", failure: null });

    // A sign-out that is not saved has not happened, on the screen either.
    writes.push("lost");
    await expect(betaPass.signOut()).rejects.toThrow();
    expect(betaPass.status()).toBe("signed-in");

    test.pass(12 * HOUR);
    test.answerRenewals(() => Response.json({ error: "refused" }, { status: 403 }));
    writes.push("lost");
    await betaPass.refresh();
    expect(betaPass.status()).toBe("signed-out");
    expect(test.stored()).toContain('"session"');
    await betaPass.refresh();
    expect(test.stored()).toBe("{}");
    expect((await restart()).status()).toBe("signed-out");
  }),
);
