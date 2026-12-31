import { NormalizedEmail } from "@t3tools/contracts/multiplayer";
import {
  BETA_PASS_APP_AUDIENCE,
  BETA_PASS_COMMONS_AUDIENCE,
  BETA_PASS_LIFETIME_SECONDS,
  BETA_PASS_REQUEST_TYP,
  BETA_PASS_TYP,
  BETA_RENEWAL_ABSOLUTE_SECONDS,
  BETA_RENEWAL_IDLE_SECONDS,
  verifyBetaPassRequest,
} from "@t3tools/shared/betaPass";
import { verifyDpopProof } from "@t3tools/shared/dpop";
import {
  EMAIL_ATTESTATION_REQUEST_TYP,
  EMAIL_ATTESTATION_TYP,
  EMAIL_CHECK_PATH,
  type EmailCheckAnswer,
  type EmailCheckInvalid,
} from "@t3tools/shared/emailAttestation";
import { memberPqcSigner } from "@t3tools/shared/memberPqc";
import { isAppSignInCallback, Z3_SIGN_IN_CALLBACK } from "@t3tools/shared/signInCallback";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { confirmPage, messagePage, serviceName } from "./signInPage.ts";

interface Bindings {
  ACCESS_ISSUER: string;
  ACCESS_AUD: string;
  ATTESTER_ORIGIN: string;
  ATTESTER_SEED: string;
  /** Whose sign-in the pages say it is. Z3's when unset. */
  SERVICE_NAME?: string;
  /**
   * Optional JSON array of further trusted return addresses: other apps, as `<scheme>://attest`, and
   * HTTPS pages such as a hosted web client.
   */
  CALLBACKS?: string;
  /** The Access group of literal addresses that may sign in, and a token that can only read it. */
  ACCESS_ACCOUNT_ID: string;
  ACCESS_GROUP_ID: string;
  ACCESS_GROUP_TOKEN: string;
  /** 32 bytes as unpadded base64url. Encrypts renewal and check tokens; not the signing seed. */
  RENEWAL_KEY?: string;
  /** SHA-256 of the store reviewer's code as base64url, and the ISO date it stops working. */
  REVIEWER_CODE_HASH?: string;
  REVIEWER_CODE_EXPIRES?: string;
}

const bytes = (value: string) => new TextEncoder().encode(value);
const digest = async (value: string | Uint8Array<ArrayBuffer>) =>
  Base64Url.encode(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", typeof value === "string" ? bytes(value) : value),
    ),
  );
const segment = (value: unknown) => Base64Url.encode(bytes(JSON.stringify(value)));
const parse = <A>(schema: Schema.Codec<A, unknown>, part: string) =>
  Schema.decodeUnknownSync(schema)(JSON.parse(Result.getOrThrow(Base64Url.decodeString(part))));
const text = Schema.Trimmed.check(Schema.isNonEmpty());
const Header = Schema.Struct({ alg: Schema.Literal("RS256"), kid: text });
const RequestHeader = Schema.Struct({
  alg: Schema.Literal("EdDSA"),
  typ: Schema.Literals([EMAIL_ATTESTATION_REQUEST_TYP, BETA_PASS_REQUEST_TYP]),
});
const RequestClaims = Schema.Struct({
  aud: text,
  envId: text,
  envKey: text,
  origin: text,
  callback: text,
  nonce: text,
  jkt: text,
  device: text,
  iat: Schema.Int,
  exp: Schema.Int,
});
const Identity = Schema.Struct({
  iss: text,
  aud: Schema.Array(text),
  type: Schema.Literal("app"),
  sub: text,
  email: Schema.String,
  exp: Schema.Int,
  iat: Schema.Int,
  nbf: Schema.optionalKey(Schema.Int),
});
const Jwks = Schema.Struct({
  keys: Schema.Array(Schema.Struct({ kid: text, kty: Schema.Literal("RSA"), n: text, e: text })),
});
const AccessGroup = Schema.Struct({
  success: Schema.Literal(true),
  result: Schema.Struct({
    include: Schema.Unknown,
    exclude: Schema.optional(Schema.NullOr(Schema.Tuple([]))),
    require: Schema.optional(Schema.NullOr(Schema.Tuple([]))),
  }),
  result_info: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        total_pages: Schema.optional(Schema.Number),
        count: Schema.optional(Schema.Number),
        total_count: Schema.optional(Schema.Number),
        cursor: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});
const decodeAccessGroup = Schema.decodeUnknownSync(AccessGroup);
// Any other kind of rule, or one that says more than an address, fails to decode, which refuses
// everybody until it is corrected.
const decodeEmailRules = Schema.decodeUnknownSync(
  Schema.NonEmptyArray(Schema.Struct({ email: Schema.Struct({ email: Schema.String }) })),
  { onExcessProperty: "error" },
);
const Renewal = Schema.Struct({
  email: NormalizedEmail,
  jkt: text,
  aud: text,
  envKey: Schema.optionalKey(text),
  issued: Schema.Int,
  renewed: Schema.Int,
});
type Renewal = typeof Renewal.Type;
/** What a commons keeps to ask about an address again. It lets nobody in and never runs out. */
const Check = Schema.Struct({ email: NormalizedEmail });
const RenewBody = Schema.fromJsonString(Schema.Struct({ token: text }));
const decodeRenewBody = Schema.decodeUnknownOption(RenewBody);
const decodeCallbacks = Schema.decodeSync(Schema.fromJsonString(Schema.Array(text)));
const decodeJwks = Schema.decodeUnknownSync(Jwks);
const headers = {
  "cache-control": "no-store",
  // Not `no-referrer`: browsers would then send the confirmation form with `Origin: null`.
  "referrer-policy": "same-origin",
  "content-security-policy":
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
};
/** Adds `headers` to a page, which brings its own content security policy. */
const send = (page: Response) => {
  for (const [name, value] of Object.entries(headers))
    if (!page.headers.has(name)) page.headers.set(name, value);
  return page;
};
// The same for every reason, so nobody learns whether an address is on the list.
const deny = async (
  env: Bindings,
  reason = "Go back to the app and start again. If this keeps happening, ask the person who invited you.",
) => send(await messagePage(403, "Access denied", reason, serviceName(env)));
const unavailable = async (env: Bindings) =>
  send(
    await messagePage(
      503,
      "Sign-in is temporarily unavailable",
      "Try again later.",
      serviceName(env),
    ),
  );
// A page of any environment renews here. No cookie is read, so any origin may ask.
const apiHeaders = {
  ...headers,
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST",
  "access-control-allow-headers": "content-type, dpop",
  "access-control-max-age": "600",
};
const reply = (
  status: number,
  body:
    | { readonly pass: string; readonly renewal?: string }
    | { readonly error: string }
    | typeof EmailCheckAnswer.Type,
  sent = apiHeaders as Readonly<Record<string, string>>,
) => Response.json(body, { status, headers: sent });
/** For good. A client signs in again, whichever of the possible reasons it was. */
const refused = () => reply(403, { error: "refused" });
/** The body as text. Undefined when it is longer, whatever length the request names. */
async function readBody(request: Request, limit: number) {
  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let [body, size] = ["", 0];
  while (reader !== undefined) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return undefined;
    }
    body += decoder.decode(value, { stream: true });
  }
  return body + decoder.decode();
}

/** Compares two digests without telling by the time it takes where they differ. */
const isSameDigest = (left: string, right: string) => {
  let difference = left.length ^ right.length;
  for (let index = 0; index < left.length; index++)
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
};

async function fetchAccessKeys(env: Bindings) {
  try {
    // oxlint-disable-next-line effecttsgo/global-fetch -- Standalone Worker uses the Cloudflare Fetch API.
    const response = await fetch(env.ACCESS_ISSUER + "/cdn-cgi/access/certs", {
      // Refused below, as it is not `ok`. Workers throw on "error", which Node allows.
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    return response.ok ? decodeJwks(await response.json()) : undefined;
  } catch {
    return undefined;
  }
}

async function verifyAccess(request: Request, env: Bindings, now: number) {
  const parts = request.headers.get("Cf-Access-Jwt-Assertion")?.split(".");
  if (
    parts?.length !== 3 ||
    !parts[0] ||
    !parts[1] ||
    !parts[2] ||
    !env.ACCESS_ISSUER.startsWith("https://")
  )
    return;
  const header = parse(Header, parts[0]);
  const jwks = await fetchAccessKeys(env);
  if (jwks === undefined) return "unavailable";
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) return;
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  if (
    !(await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      new Uint8Array(Result.getOrThrow(Base64Url.decode(parts[2]))),
      bytes(parts[0] + "." + parts[1]),
    ))
  )
    return;
  const claims = parse(Identity, parts[1]);
  if (
    claims.iss !== env.ACCESS_ISSUER ||
    !claims.aud.includes(env.ACCESS_AUD) ||
    claims.exp <= now ||
    claims.iat > now ||
    (claims.nbf ?? 0) > now
  )
    return;
  return { sub: claims.sub, email: NormalizedEmail.make(claims.email.trim().toLowerCase()) };
}

/** The addresses of the group. Undefined when it cannot be read exactly, which is never an answer. */
async function fetchList(group: string, env: Bindings) {
  try {
    // oxlint-disable-next-line effecttsgo/global-fetch -- Standalone Worker uses the Cloudflare Fetch API.
    const response = await fetch(group, {
      headers: { authorization: `Bearer ${env.ACCESS_GROUP_TOKEN}` },
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return undefined;
    const { result, result_info: info } = decodeAccessGroup(await response.json());
    // One of several pages is not the list.
    if ((info?.total_pages ?? 1) > 1 || info?.cursor) return undefined;
    if (info?.count !== undefined && info.count < (info.total_count ?? 0)) return undefined;
    return new Set(
      decodeEmailRules(result.include).map((rule) => rule.email.email.trim().toLowerCase()),
    );
  } catch {
    return undefined;
  }
}

const LIST_SECONDS = 30;
/** How long an attempt to read the list counts, whether or not it worked. */
const ATTEMPT_SECONDS = 5;
/** Longer than `fetchList` takes. A read whose request was cancelled never says that it ended. */
const READING_SECONDS = 6;
let list:
  | {
      readonly group: string;
      emails: ReadonlySet<string> | undefined;
      readAt: number;
      readingSince: number | undefined;
    }
  | undefined;

/**
 * Whether the one list has this address. Undefined when that is not known. The list is kept for a
 * moment and read by one request at a time, as anyone with a token may ask without end and
 * Cloudflare limits how often it is read.
 */
async function isListed(email: string, env: Bindings, now: number, isSigningIn = false) {
  const group = `https://api.cloudflare.com/client/v4/accounts/${env.ACCESS_ACCOUNT_ID}/access/groups/${env.ACCESS_GROUP_ID}`;
  if (list?.group !== group)
    list = { group, emails: undefined, readAt: -Infinity, readingSince: undefined };
  const kept = list;
  for (let waits = 0; ; waits++) {
    const age = now - kept.readAt;
    const isReading = kept.readingSince !== undefined && now - kept.readingSince < READING_SECONDS;
    const listed = kept.emails?.has(email);
    const lasts =
      // Someone who was just added signs in without waiting for the list to run out.
      kept.emails === undefined || (isSigningIn && !listed)
        ? ATTEMPT_SECONDS
        : isReading
          ? 2 * LIST_SECONDS
          : LIST_SECONDS;
    if (age <= lasts) return listed;
    if (!isReading) break;
    if (waits === 60) return undefined;
    // Looks again instead of awaiting that read: a Worker's request cannot await another's.
    // oxlint-disable-next-line effecttsgo/global-timers -- Standalone Worker without an Effect runtime.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  kept.readingSince = now;
  const emails = await fetchList(group, env);
  if (kept.readingSince === now) {
    kept.emails = emails;
    kept.readAt = now;
    kept.readingSince = undefined;
  }
  return emails?.has(email);
}

async function cipher<S extends Schema.Codec<unknown, unknown>>(
  env: Bindings,
  purpose: "z3-beta-renewal" | "z3-email-check",
  schema: S,
) {
  const decode = Schema.decodeUnknownSync(Schema.fromJsonString(schema));
  const raw = Result.getOrThrow(Base64Url.decode(env.RENEWAL_KEY ?? ""));
  if (raw.length !== 32) throw new Error("Invalid renewal key");
  const seed = Result.getOrThrow(Base64Url.decode(env.ATTESTER_SEED));
  if (Base64Url.encode(raw) === Base64Url.encode(seed)) throw new Error("Invalid renewal key");
  const kid = (await digest(new Uint8Array(raw))).slice(0, 8);
  const key = await crypto.subtle.importKey("raw", new Uint8Array(raw), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  const algorithm = (iv: Uint8Array<ArrayBuffer>) => ({
    name: "AES-GCM",
    iv,
    // So a token of one kind never opens as the other.
    additionalData: bytes(`${purpose}.${kid}`),
  });
  return {
    seal: async (content: S["Type"]) => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(
        algorithm(iv),
        key,
        bytes(JSON.stringify(content)),
      );
      return [kid, Base64Url.encode(iv), Base64Url.encode(new Uint8Array(sealed))].join(".");
    },
    /** Undefined unless this key sealed it. */
    open: async (token: string) => {
      const [id, iv, sealed, extra] = token.split(".");
      if (id !== kid || !iv || !sealed || extra !== undefined) return undefined;
      const parts = Result.all([Base64Url.decode(iv), Base64Url.decode(sealed)]);
      if (Result.isFailure(parts) || parts.success[0].length !== 12) return undefined;
      return crypto.subtle
        .decrypt(algorithm(new Uint8Array(parts.success[0])), key, new Uint8Array(parts.success[1]))
        .then((plain) => decode(new TextDecoder().decode(plain)))
        .catch(() => undefined);
    },
  };
}

const renewalCipher = (env: Bindings) => cipher(env, "z3-beta-renewal", Renewal);
const checkCipher = (env: Bindings) => cipher(env, "z3-email-check", Check);

async function verifySignedRequest(raw: string, typ: string, env: Bindings, now: number) {
  const parts = raw.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return;
  if (parse(RequestHeader, parts[0]).typ !== typ) return;
  const claims = parse(RequestClaims, parts[1]);
  if (
    claims.aud !== env.ATTESTER_ORIGIN ||
    claims.iat > now + 15 ||
    claims.exp <= now ||
    claims.exp > claims.iat + 300
  )
    return;
  const spki = new Uint8Array(Result.getOrThrow(Base64Url.decode(claims.envKey)));
  const key = await crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
  const verified = await crypto.subtle.verify(
    { name: "Ed25519" },
    key,
    new Uint8Array(Result.getOrThrow(Base64Url.decode(parts[2]))),
    bytes(parts[0] + "." + parts[1]),
  );
  if (!verified) return;
  return { ...claims, envKeyThumbprint: await digest(spki) };
}

const isListedCallback = (callback: string, env: Bindings) =>
  env.CALLBACKS ? decodeCallbacks(env.CALLBACKS).includes(callback) : false;

const isAllowedApp = (callback: string, env: Bindings) =>
  callback === Z3_SIGN_IN_CALLBACK ||
  (isAppSignInCallback(callback) && isListedCallback(callback, env));

function isAllowedCallback(origin: string, callback: string, env: Bindings): boolean {
  if (origin.startsWith("https://") && callback === `${origin}/pair`) return true;
  if (isAllowedApp(callback, env)) return true;
  if (!isListedCallback(callback, env)) return false;
  const parsed = new URL(callback);
  return parsed.protocol === "https:" && parsed.href === callback && !parsed.hash;
}

/** Whom a confirmed sign-in is for: one environment, or the app on this device. */
interface SignIn {
  readonly to: string;
  readonly device: string;
  readonly callback: string;
  readonly nonce: string;
  readonly jkt: string;
  readonly environment?: { readonly id: string; readonly keyThumbprint: string };
}

async function readSignIn(url: URL, env: Bindings, now: number): Promise<SignIn | Response> {
  const invalid = () =>
    deny(env, "This sign-in request is invalid or expired. Start again from the app.");
  const notAllowed = () =>
    deny(
      env,
      "The app or page that asked for this sign-in is not allowed to receive it. Ask the person who runs this machine.",
    );
  const raw = url.searchParams.get("req") ?? "";
  const proof = url.searchParams.get("proof");
  if (url.pathname === "/pass" && proof !== null) {
    const request = verifyBetaPassRequest({
      issuer: env.ATTESTER_ORIGIN,
      request: raw,
      proof,
      nowEpochSeconds: now,
    });
    if (request === undefined) return invalid();
    if (!isAllowedApp(request.callback, env)) return notAllowed();
    return { ...request, to: serviceName(env) };
  }
  const isPass = url.pathname === "/pass";
  const signed = await verifySignedRequest(
    raw,
    isPass ? BETA_PASS_REQUEST_TYP : EMAIL_ATTESTATION_REQUEST_TYP,
    env,
    now,
  );
  if (!signed) return invalid();
  const { envId, origin, nonce, jkt, device, callback, envKeyThumbprint } = signed;
  if (new URL(origin).origin !== origin || !["http:", "https:"].includes(new URL(origin).protocol))
    return deny(env);
  // A pass for a page goes to that page only. An installed app signs its own request.
  if (
    isPass
      ? !origin.startsWith("https://") || callback !== `${origin}/pair`
      : !isAllowedCallback(origin, callback, env)
  )
    return notAllowed();
  if (
    !/^[\w-]{43}$/u.test(jkt) ||
    !/^[\w-]{43}$/u.test(nonce) ||
    !/^[\p{L}\p{N} ._()-]{1,64}$/u.test(device)
  )
    return deny(env);
  return {
    to: origin,
    device,
    callback,
    nonce,
    jkt,
    environment: { id: envId, keyThumbprint: envKeyThumbprint },
  };
}

async function handle(request: Request, env: Bindings) {
  const url = new URL(request.url);
  if (url.origin !== env.ATTESTER_ORIGIN || url.protocol !== "https:") return deny(env);
  const mint = async (typ: string, payload: Record<string, unknown>, manifest = false) => {
    const signer = memberPqcSigner(env.ATTESTER_SEED);
    const kid = await digest(JSON.stringify(signer.jwk));
    const key = { kid, alg: signer.jwk.alg, jwk: signer.jwk };
    const data =
      segment({ typ, alg: key.alg, kid }) +
      "." +
      segment({ iss: url.origin, ...payload, ...(manifest ? { gen: 1, keys: [key] } : {}) });
    return { token: data + "." + signer.sign(bytes(data)), spki: Base64Url.encode(signer.spki) };
  };
  if (url.pathname === "/keys" && request.method === "GET")
    return Response.json(await mint("t3-relay-key-manifest+jwt", {}, true), { headers });
  // oxlint-disable-next-line effecttsgo/global-date -- Worker clock sampled once for both assertion validation and issuance.
  const now = Math.floor(Date.now() / 1000);
  const issuePass = async (renewal: Renewal) => ({
    pass: (
      await mint(BETA_PASS_TYP, {
        aud: renewal.aud,
        ...(renewal.envKey === undefined ? {} : { env_key: renewal.envKey }),
        cnf: { jkt: renewal.jkt },
        iat: now,
        exp: now + BETA_PASS_LIFETIME_SECONDS,
      })
    ).token,
    renewal: await (await renewalCipher(env)).seal(renewal),
  });

  if (url.pathname === EMAIL_CHECK_PATH) {
    const invalid: typeof EmailCheckInvalid.Type = { error: "invalid_token" };
    const body =
      request.method === "POST"
        ? decodeRenewBody(await readBody(request, 4096))
        : Option.none<typeof RenewBody.Type>();
    if (Option.isNone(body)) return reply(401, invalid, headers);
    // Never a refusal: another key here must not end anyone's access at once.
    const check = await (await checkCipher(env)).open(body.value.token);
    if (check === undefined) return reply(401, invalid, headers);
    const listed = await isListed(check.email, env, now);
    return listed === undefined
      ? reply(503, { error: "unavailable" }, headers)
      : reply(200, { listed }, headers);
  }

  if (url.pathname === "/renew" || url.pathname === "/reviewer") {
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: apiHeaders });
    if (request.method !== "POST") return refused();
    const body = decodeRenewBody(await readBody(request, 4096));
    if (Option.isNone(body)) return refused();
    const { token } = body.value;
    const proof = verifyDpopProof({
      proof: request.headers.get("dpop"),
      method: "POST",
      url: url.origin + url.pathname,
      nowEpochSeconds: now,
      expectedAccessToken: token,
    });
    // Says nothing about the token, so a device whose clock is wrong stays signed in.
    if (!proof.ok) return reply(401, { error: "invalid_proof" });
    if (url.pathname === "/reviewer") {
      const expires = Math.floor(Date.parse(env.REVIEWER_CODE_EXPIRES ?? "") / 1000);
      if (
        token.length < 24 ||
        !(expires > now) ||
        !isSameDigest(await digest(token), env.REVIEWER_CODE_HASH ?? "")
      )
        return refused();
      const { token: pass } = await mint(BETA_PASS_TYP, {
        aud: BETA_PASS_APP_AUDIENCE,
        cnf: { jkt: proof.thumbprint },
        iat: now,
        exp: expires,
      });
      return reply(200, { pass });
    }
    const renewal = await (await renewalCipher(env)).open(token);
    if (
      renewal === undefined ||
      renewal.jkt !== proof.thumbprint ||
      renewal.renewed + BETA_RENEWAL_IDLE_SECONDS <= now ||
      renewal.issued + BETA_RENEWAL_ABSOLUTE_SECONDS <= now
    )
      return refused();
    const listed = await isListed(renewal.email, env, now);
    if (listed === undefined) return reply(503, { error: "unavailable" });
    if (!listed) return refused();
    return reply(200, await issuePass({ ...renewal, renewed: now }));
  }

  if (url.pathname !== "/attest" && url.pathname !== "/pass") return deny(env);
  // Without a usable key, the commons asks the person to sign in again instead.
  const sealCheck = async (email: Renewal["email"]) => {
    try {
      return { check: await (await checkCipher(env)).seal({ email }) };
    } catch {
      return {};
    }
  };
  const identity = await verifyAccess(request, env, now);
  if (identity === "unavailable") return unavailable(env);
  if (!identity) return deny(env);
  const listed = await isListed(identity.email, env, now, true);
  if (listed === undefined) return unavailable(env);
  if (!listed) return deny(env);
  const signIn = await readSignIn(url, env, now);
  if (signIn instanceof Response) return signIn;
  const { environment, callback, nonce, jkt } = signIn;
  const cookieName = "__Host-z3-confirm";
  const binding = (csrf: string) =>
    digest(JSON.stringify([csrf, identity.sub, identity.email, url.href]));
  if (request.method === "GET") {
    const csrf = Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
    const page = send(
      await confirmPage({
        service: serviceName(env),
        email: identity.email,
        to: signIn.to,
        device: signIn.device,
        csrf,
        target: callback.startsWith("https://")
          ? new URL(callback).origin
          : new URL(callback).protocol,
      }),
    );
    page.headers.set(
      "set-cookie",
      `${cookieName}=${await binding(csrf)}; Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Strict`,
    );
    return page;
  }
  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== url.origin ||
    request.headers.get("content-type") !== "application/x-www-form-urlencoded"
  )
    return deny(env);
  const csrf = new URLSearchParams(await readBody(request, 256)).get("csrf");
  if (
    !csrf ||
    !request.headers
      .get("cookie")
      ?.split(/;\s*/u)
      .includes(cookieName + "=" + (await binding(csrf)))
  )
    return deny(env);
  const result =
    url.pathname === "/pass"
      ? await issuePass({
          email: identity.email,
          jkt,
          ...(environment === undefined
            ? { aud: BETA_PASS_COMMONS_AUDIENCE }
            : { aud: "env:" + environment.id, envKey: environment.keyThumbprint }),
          issued: now,
          renewed: now,
        })
      : {
          emailJwt: (
            await mint(EMAIL_ATTESTATION_TYP, {
              ...identity,
              aud: "env:" + environment?.id,
              env_key: environment?.keyThumbprint,
              nonce,
              cnf: { jkt },
              ...(await sealCheck(identity.email)),
              iat: now,
              exp: now + 60,
            })
          ).token,
        };
  const target = new URL(callback);
  target.hash = new URLSearchParams({ ...result, nonce }).toString();
  return new Response(null, {
    status: 303,
    headers: {
      ...headers,
      location: target.href,
      "set-cookie": cookieName + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
    },
  });
}

export default {
  fetch: (request: Request, env: Bindings) =>
    handle(request, env).catch(() =>
      // A misconfigured Worker must not read as a refusal, which signs a device out for good.
      ["/renew", "/reviewer", EMAIL_CHECK_PATH].includes(new URL(request.url).pathname)
        ? reply(503, { error: "unavailable" })
        : deny(env),
    ),
};
