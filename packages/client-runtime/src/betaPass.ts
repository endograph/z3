// oxlint-disable effecttsgo/global-date -- Apps call this from React handlers and their fetch, outside an Effect runtime.
/**
 * The private beta in an app. Temporary: delete this module and follow the compile errors.
 * An environment that needs a pass says so before it spends anything, so `fetch` sends every
 * request as before and only answers that refusal.
 */
import { MEMBER_ENROLL_PATH } from "@t3tools/contracts/multiplayer";
import {
  BETA_PASS_APP_AUDIENCE,
  BETA_PASS_COMMONS_AUDIENCE,
  BETA_PASS_HEADER,
  BETA_PASS_NATIVE_CALLBACK,
  BETA_PASS_PATH,
  BETA_PASS_PROOF_HEADER,
  BETA_RENEWAL_ABSOLUTE_SECONDS,
  BETA_RENEWAL_IDLE_SECONDS,
  BETA_SIGN_IN_PATH,
  betaPassIssuer,
  encodeBetaPassRequest,
  readBetaPass,
  type BetaPassClaims,
} from "@t3tools/shared/betaPass";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { ManagedRelayDpopProofInput, ManagedRelayDpopSigner } from "./relay/managedRelay.ts";

/**
 * Only `signed-out` needs the sign-in screen, and in a page only if its environment's session state
 * has `betaPassRequired`. A device stays `signed-in` offline. No commons accepts a `reviewer`.
 */
export type BetaPassStatus = "off" | "loading" | "signed-out" | "signed-in" | "reviewer";

export interface BetaPassOptions {
  /** Build values. Without them the gate is off. */
  readonly issuer: string;
  readonly publicKeys: string;
  /** One value of up to 16 kB. It works only with this device's key, but keep it private. */
  readonly storage: {
    readonly read: () => Promise<string | null | undefined>;
    readonly write: (value: string) => Promise<void>;
  };
  /** The key that also signs this app's other DPoP proofs. */
  readonly signer: () => Promise<ManagedRelayDpopSigner["Service"]>;
  readonly random: () => Uint8Array;
  /** Shown on the confirmation page. Letters, digits, spaces and `._()-`, 64 at most. */
  readonly device: string;
  /** Opens the sign-in: the system browser from an app, this same tab from a page. */
  readonly open: (url: string) => unknown;
  readonly fetch: typeof globalThis.fetch;
  /** The origin of the environment that serves this page. Leave it out in an installed app. */
  readonly page?: string;
}

export interface BetaPass {
  readonly status: () => BetaPassStatus;
  /** Calls back when `status` changed. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Reads storage and keeps the pass fresh until the returned function is called. */
  readonly start: () => () => void;
  /** Renews a pass that is due. Call it when the app comes to the front or back online. */
  readonly refresh: () => Promise<void>;
  /** Opens the sign-in. False if it could not start. `status` changes once it is done. */
  readonly signIn: () => Promise<boolean>;
  /**
   * Undefined for a URL that is not a finished sign-in. Otherwise remove it from the address bar
   * and history at once; it resolves to whether this device asked for it and is now signed in.
   */
  readonly acceptCallback: (url: string) => Promise<boolean> | undefined;
  /** Signs a store reviewer in with their code. */
  readonly enterCode: (code: string) => Promise<"signed-in" | "refused" | "unavailable">;
  /** Rejects if it could not be saved. The device then stays signed in. */
  readonly signOut: () => Promise<void>;
  /** `options.fetch`, which shows the pass to an environment that asks for it. */
  readonly fetch: typeof globalThis.fetch;
}

const RENEW_AFTER_MS = 12 * 3600_000;
const CHECK_EVERY_MS = 15 * 60_000;
const SIGN_IN_LIFETIME_MS = 15 * 60_000;

/** Requests that show the pass themselves, as no session of theirs exists yet or still works. */
const SIGNING_IN = new Set(["/oauth/token", "/api/auth/browser-session", MEMBER_ENROLL_PATH]);
const SESSION_STATE_PATH = "/api/auth/session";

const Session = Schema.Struct({
  pass: Schema.String,
  jkt: Schema.String,
  passUntil: Schema.Number,
  /** Missing for a reviewer, whose pass cannot be renewed. */
  renewal: Schema.optionalKey(Schema.String),
  signedInAt: Schema.Number,
  renewedAt: Schema.Number,
});
type Session = typeof Session.Type;
const Stored = Schema.fromJsonString(
  Schema.Struct({
    session: Schema.optionalKey(Session),
    pending: Schema.optionalKey(Schema.Struct({ nonce: Schema.String, until: Schema.Number })),
  }),
);
type Stored = typeof Stored.Type;
const decodeStored = Schema.decodeUnknownOption(Stored);
const encodeStored = Schema.encodeSync(Stored);
const decodeSignIn = Schema.decodeUnknownOption(Schema.Struct({ url: Schema.String }));
const Issued = Schema.Struct({ pass: Schema.String, renewal: Schema.optionalKey(Schema.String) });
const decodeIssued = Schema.decodeUnknownOption(Issued);
const isRefused = Schema.is(Schema.Struct({ error: Schema.Literal("refused") }));
const asksForPass = Schema.is(
  Schema.Union([
    Schema.Struct({ credentialFailureReason: Schema.Literal("beta_pass_required") }),
    Schema.Struct({ reason: Schema.Literal("beta_pass_required") }),
  ]),
);
const isUnadmittedSession = Schema.is(
  Schema.Struct({ authenticated: Schema.Literal(true), betaPassRequired: Schema.Literal(true) }),
);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const readJson = (response: Response): Promise<unknown> => response.json().catch(() => undefined);

const signedInUntil = (session: Session) =>
  session.renewal === undefined
    ? session.passUntil
    : Math.min(
        session.renewedAt + BETA_RENEWAL_IDLE_SECONDS * 1000,
        session.signedInAt + BETA_RENEWAL_ABSOLUTE_SECONDS * 1000,
      );

export function makeBetaPass(options: BetaPassOptions): BetaPass {
  const pinned = betaPassIssuer(options.issuer, options.publicKeys);
  const { page } = options;
  // Only an HTTPS page can finish a sign-in, and it must be the page of an environment.
  if (pinned === undefined || (page !== undefined && !page.startsWith("https://"))) {
    return {
      status: () => "off",
      subscribe: () => () => {},
      start: () => () => {},
      refresh: async () => {},
      signIn: async () => false,
      acceptCallback: () => undefined,
      enterCode: async () => "unavailable",
      signOut: async () => {},
      fetch: options.fetch,
    };
  }

  const callback = page === undefined ? BETA_PASS_NATIVE_CALLBACK : `${page}/pair`;
  let stored: Stored = {};
  /** The state storage holds. It is not `stored` while a refusal could not be written. */
  let written: Stored = stored;
  let status: BetaPassStatus = "loading";
  let loading: Promise<void> | undefined;
  let renewing: Promise<void> | undefined;
  let writing: Promise<void> = Promise.resolve();
  /** Counts sign-ins and sign-outs, so that a slower one that began before gives up. */
  let changes = 0;
  const listeners = new Set<() => void>();
  /** The environments that asked for a pass, and how this app signed its last request there in. */
  const gated = new Map<
    string,
    { readonly authorization: string | null; readonly credentials?: RequestCredentials }
  >();
  if (page !== undefined) gated.set(page, { authorization: null, credentials: "include" });

  const updateStatus = () => {
    const { session } = stored;
    const next =
      session === undefined || signedInUntil(session) <= Date.now()
        ? "signed-out"
        : session.renewal === undefined
          ? "reviewer"
          : "signed-in";
    if (next === status) return;
    status = next;
    for (const listener of listeners) listener();
  };
  const write = async (next: Stored) => {
    await options.storage.write(encodeStored(next));
    written = next;
  };
  /** One at a time, so that the last state is what stays. */
  const inTurn = <A>(run: () => Promise<A>): Promise<A> => {
    const result = writing.then(run);
    writing = result.then(
      () => {},
      () => {},
    );
    return result;
  };
  /**
   * Counts only once it is written, so a restart never disagrees with the screen. `change` gets the
   * state at its turn, and may give up by returning undefined.
   */
  const save = (change: (now: Stored) => Stored | undefined) =>
    inTurn(async () => {
      const before = stored;
      const began = changes;
      const next = change(before);
      if (next === undefined) return false;
      await write(next);
      // Only `drop` and `signOut` can have come in between, and they write after this.
      const kept = stored === before && changes === began ? next : change(stored);
      if (kept === undefined) return false;
      stored = kept;
      updateStatus();
      return true;
    });
  const writeDropped = () =>
    inTurn(async () => {
      if (written !== stored) await write(stored);
    });
  /** Counts at once. If it cannot be written, `refresh` tries again. */
  const drop = async (rest: Stored) => {
    stored = rest;
    updateStatus();
    await writeDropped();
  };
  const saveSignIn = (session: Session) => {
    const own = ++changes;
    return save((now) => (changes === own ? { ...now, session } : undefined));
  };
  const thumbprint = async () => Effect.runPromise((await options.signer()).thumbprint);
  const prove = async (input: ManagedRelayDpopProofInput) =>
    Effect.runPromise((await options.signer()).createProof(input));

  const load = () =>
    (loading ??= (async () => {
      const saved = Option.getOrElse(decodeStored(await options.storage.read()), () => ({}));
      const { session, ...rest }: Stored = saved;
      // A pass of a key this device no longer has is worth nothing.
      const isOurs = session !== undefined && session.jkt === (await thumbprint());
      stored = written = isOurs ? saved : rest;
      updateStatus();
    })().catch((error: unknown) => {
      loading = undefined;
      throw error;
    }));

  const read = async (
    token: string,
    isAudience: (aud: BetaPassClaims["aud"]) => boolean,
  ): Promise<Pick<Session, "pass" | "jkt" | "passUntil"> | undefined> => {
    const claims = readBetaPass(pinned, token, Math.floor(Date.now() / 1000));
    if (claims === undefined || !isAudience(claims.aud)) return undefined;
    const { jkt } = claims.cnf;
    if (jkt !== (await thumbprint())) return undefined;
    return { pass: token, jkt, passUntil: claims.exp * 1000 };
  };
  const isOwnAudience = (aud: string) =>
    page === undefined ? aud === BETA_PASS_COMMONS_AUDIENCE : aud.startsWith("env:");

  /** Asks the issuer for a pass with a token of ours: a renewal token or a reviewer's code. */
  const exchange = async (
    path: "/renew" | "/reviewer",
    token: string,
  ): Promise<typeof Issued.Type | "refused" | "unavailable"> => {
    const url = pinned.issuer + path;
    const response = await options.fetch(url, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        DPoP: await prove({ method: "POST", url, accessToken: token }),
      },
      body: encodeJson({ token }),
    });
    const body = await readJson(response);
    if (response.status === 403 && isRefused(body)) return "refused";
    const issued = response.ok ? decodeIssued(body) : Option.none();
    return Option.isSome(issued) ? issued.value : "unavailable";
  };

  /** Only a definite refusal signs the device out. Anything else tries again later. */
  const renew = () =>
    (renewing ??= (async () => {
      const { session } = stored;
      if (session?.renewal === undefined || status !== "signed-in") return;
      const issued = await exchange("/renew", session.renewal);
      if (issued === "unavailable") return;
      const renewed = issued === "refused" ? undefined : await read(issued.pass, isOwnAudience);
      // Someone signed out, or in again, meanwhile.
      if (stored.session !== session) return;
      const { session: _, ...rest } = stored;
      if (issued === "refused") return await drop(rest);
      if (renewed === undefined || issued.renewal === undefined) return;
      const { renewal } = issued;
      const next = { ...session, ...renewed, renewal, renewedAt: Date.now() };
      if (await save((now) => (now.session === session ? { ...now, session: next } : undefined)))
        await presentToAll();
    })()
      .catch(() => {})
      .finally(() => {
        renewing = undefined;
      }));

  const refresh = async () => {
    await load().catch(() => {});
    if (status === "loading") return;
    updateStatus();
    if (written !== stored) await writeDropped().catch(() => {});
    const { session } = stored;
    if (session !== undefined && Date.now() >= session.renewedAt + RENEW_AFTER_MS) await renew();
  };

  /** Headers that show the pass in one request. Undefined without a pass that is valid now. */
  const passHeaders = async (
    method: ManagedRelayDpopProofInput["method"],
    url: string,
    mayRenew = true,
  ): Promise<Record<string, string> | undefined> => {
    await load();
    if (mayRenew && stored.session && stored.session.passUntil <= Date.now() + 60_000)
      await renew();
    const { session } = stored;
    if (status !== "signed-in" || session === undefined || session.passUntil <= Date.now())
      return undefined;
    return {
      [BETA_PASS_HEADER]: session.pass,
      [BETA_PASS_PROOF_HEADER]: await prove({ method, url, accessToken: session.pass }),
    };
  };

  /** The request's own headers with a new DPoP proof, as an environment accepts each one once. */
  const signAgain = async (
    method: ManagedRelayDpopProofInput["method"],
    url: string,
    source: HeadersInit | undefined,
  ) => {
    const headers = new Headers(source);
    const accessToken = /^DPoP (.+)$/iu.exec(headers.get("authorization") ?? "")?.[1];
    if (headers.has("dpop") || accessToken !== undefined)
      headers.set(
        "dpop",
        await prove({ method, url, ...(accessToken === undefined ? {} : { accessToken }) }),
      );
    return headers;
  };

  /** Admits the session that this app's requests to `origin` use. */
  const present = async (origin: string, mayRenew = true) => {
    const access = gated.get(origin);
    const url = origin + BETA_PASS_PATH;
    const shown = await passHeaders("POST", url, mayRenew);
    if (access === undefined || shown === undefined) return false;
    const { authorization, ...init } = access;
    const headers = await signAgain("POST", url, authorization === null ? {} : { authorization });
    for (const [name, value] of Object.entries(shown)) headers.set(name, value);
    const response = await options.fetch(url, {
      ...init,
      method: "POST",
      redirect: "error",
      headers,
    });
    return response.status === 204;
  };
  /** Runs within a renewal too, which a renewal of its own would wait for. */
  const presentToAll = async () => {
    await Promise.allSettled([...gated.keys()].map((origin) => present(origin, false)));
  };

  const signedFetch: typeof globalThis.fetch = async (input, init) => {
    const response = await options.fetch(input, init);
    // This app's environment requests all name their URL and carry a body it can send again.
    const body = init?.body;
    if (
      (typeof input !== "string" && !(input instanceof URL)) ||
      !(body == null || typeof body === "string" || body instanceof Uint8Array)
    )
      return response;
    const isRefusal = response.status === 401 || response.status === 403;
    const isSessionState = response.ok && String(input).includes(SESSION_STATE_PATH);
    if (gated.size === 0 && !isRefusal && !isSessionState) return response;
    let url: URL;
    try {
      url = new URL(String(input), page);
    } catch {
      return response;
    }
    // A page signs in to the one environment that serves it, and nobody asks for the issuer.
    if (url.origin === pinned.issuer || (page !== undefined && url.origin !== page))
      return response;
    if (!isRefusal && isSessionState && url.pathname !== SESSION_STATE_PATH) return response;
    const authorization = new Headers(init?.headers).get("authorization");
    const learn = () =>
      gated.set(url.origin, {
        authorization,
        ...(init?.credentials === undefined ? {} : { credentials: init.credentials }),
      });
    if (page === undefined && authorization !== null && gated.has(url.origin)) learn();
    if (!isRefusal && !isSessionState) return response;
    const answer = await readJson(response.clone());
    if (!(isRefusal ? asksForPass(answer) : isUnadmittedSession(answer))) return response;
    if (page === undefined && !gated.has(url.origin)) learn();

    const method = (init?.method ?? "GET").toUpperCase() as ManagedRelayDpopProofInput["method"];
    try {
      if (!SIGNING_IN.has(url.pathname)) {
        if (!(await present(url.origin))) return response;
        const headers = await signAgain(method, url.href, init?.headers);
        return await options.fetch(input, { ...init, headers });
      }
      const shown = await passHeaders(method, url.href);
      if (shown === undefined) return response;
      const headers = await signAgain(method, url.href, init?.headers);
      for (const [name, value] of Object.entries(shown)) headers.set(name, value);
      return await options.fetch(input, { ...init, redirect: "error", headers });
    } catch {
      return response;
    }
  };

  const accept = async (params: URLSearchParams) => {
    await load();
    const { pending } = stored;
    const began = changes;
    const [pass, renewal] = [params.get("pass"), params.get("renewal")];
    if (pending === undefined || params.get("nonce") !== pending.nonce) return false;
    const { pending: _, ...rest } = stored;
    await drop(rest);
    if (pending.until <= Date.now() || !pass || !renewal) return false;
    const session = await read(pass, isOwnAudience);
    if (session === undefined || changes !== began) return false;
    const now = Date.now();
    if (!(await saveSignIn({ ...session, renewal, signedInAt: now, renewedAt: now }))) return false;
    await presentToAll();
    return true;
  };

  return {
    status: () => status,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: () => {
      void refresh();
      // oxlint-disable-next-line effecttsgo/global-timers -- Owned by the app, which stops it.
      const timer = setInterval(() => void refresh(), CHECK_EVERY_MS);
      return () => clearInterval(timer);
    },
    refresh,
    signIn: async () => {
      try {
        await load();
        const began = changes;
        const nonce = Base64Url.encode(options.random());
        let url: string;
        if (page === undefined) {
          const request = encodeBetaPassRequest({
            nonce,
            device: options.device,
            nowEpochSeconds: Math.floor(Date.now() / 1000),
          });
          const target = `${pinned.issuer}/pass`;
          const proof = await prove({ method: "GET", url: target, accessToken: request });
          url = `${target}?${new URLSearchParams({ req: request, proof }).toString()}`;
        } else {
          const target = page + BETA_SIGN_IN_PATH;
          const response = await options.fetch(target, {
            method: "POST",
            redirect: "error",
            headers: {
              "content-type": "application/json",
              DPoP: await prove({ method: "POST", url: target }),
            },
            body: encodeJson({ nonce, device: options.device }),
          });
          const answer = response.ok ? decodeSignIn(await readJson(response)) : Option.none();
          if (Option.isNone(answer) || !answer.value.url.startsWith(`${pinned.issuer}/pass?`))
            return false;
          url = answer.value.url;
        }
        const pending = { nonce, until: Date.now() + SIGN_IN_LIFETIME_MS };
        if (!(await save((now) => (changes === began ? { ...now, pending } : undefined))))
          return false;
        await options.open(url);
        return true;
      } catch {
        return false;
      }
    },
    acceptCallback: (url) => {
      const [address, fragment] = url.split("#", 2);
      if (address !== callback || fragment === undefined) return undefined;
      const params = new URLSearchParams(fragment);
      return params.has("pass") ? accept(params).catch(() => false) : undefined;
    },
    enterCode: async (code) => {
      try {
        await load();
        const began = changes;
        const issued = await exchange("/reviewer", code.trim());
        if (typeof issued === "string") return issued;
        const session = await read(issued.pass, (aud) => aud === BETA_PASS_APP_AUDIENCE);
        if (session === undefined || changes !== began) return "unavailable";
        const now = Date.now();
        const isSaved = await saveSignIn({ ...session, signedInAt: now, renewedAt: now });
        return isSaved ? "signed-in" : "unavailable";
      } catch {
        return "unavailable";
      }
    },
    signOut: async () => {
      await load();
      changes += 1;
      // At once, so that a sign-in which returns during the write is not accepted.
      const { pending, ...rest } = stored;
      if (pending !== undefined) stored = rest;
      await save(() => ({}));
      for (const origin of gated.keys()) if (origin !== page) gated.delete(origin);
    },
    fetch: signedFetch,
  };
}
