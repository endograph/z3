import { NormalizedEmail } from "@t3tools/contracts/multiplayer";
import {
  EMAIL_ATTESTATION_REQUEST_TYP,
  EMAIL_ATTESTATION_TYP,
} from "@t3tools/shared/emailAttestation";
import { memberPqcSigner } from "@t3tools/shared/memberPqc";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

interface Bindings {
  ACCESS_ISSUER: string;
  ACCESS_AUD: string;
  ATTESTER_ORIGIN: string;
  ATTESTER_SEED: string;
  /** Optional JSON array of additional trusted HTTPS callback URLs (e.g. a hosted web client). */
  CALLBACKS?: string;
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
  typ: Schema.Literal(EMAIL_ATTESTATION_REQUEST_TYP),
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
const decodeCallbacks = Schema.decodeSync(Schema.fromJsonString(Schema.Array(text)));
const decodeJwks = Schema.decodeUnknownSync(Jwks);
const headers = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
};
const deny = (reason = "Access denied") => new Response(reason, { status: 403, headers });
const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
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
  // oxlint-disable-next-line effecttsgo/global-fetch -- Standalone Worker uses the Cloudflare Fetch API.
  const response = await fetch(env.ACCESS_ISSUER + "/cdn-cgi/access/certs", { redirect: "error" });
  if (!response.ok) return;
  const jwk = decodeJwks(await response.json()).keys.find((k) => k.kid === header.kid);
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

async function verifySignedRequest(raw: string, env: Bindings, now: number) {
  const parts = raw.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return;
  parse(RequestHeader, parts[0]);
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

function isAllowedCallback(origin: string, callback: string, env: Bindings): boolean {
  if (callback === "z3://attest") return true;
  if (origin.startsWith("https://") && callback === `${origin}/pair`) return true;
  if (!env.CALLBACKS) return false;
  const extra = decodeCallbacks(env.CALLBACKS);
  if (!extra.includes(callback)) return false;
  const parsed = new URL(callback);
  return parsed.protocol === "https:" && parsed.href === callback && !parsed.hash;
}

async function handle(request: Request, env: Bindings) {
  const url = new URL(request.url);
  if (url.origin !== env.ATTESTER_ORIGIN || url.protocol !== "https:") return deny();
  const mint = async (typ: string, payload: Record<string, unknown>) => {
    const signer = memberPqcSigner(env.ATTESTER_SEED);
    const kid = await digest(JSON.stringify(signer.jwk));
    const key = { kid, alg: signer.jwk.alg, jwk: signer.jwk };
    const data =
      segment({ typ, alg: key.alg, kid }) +
      "." +
      segment({
        iss: url.origin,
        ...payload,
        ...(typ === EMAIL_ATTESTATION_TYP ? {} : { gen: 1, keys: [key] }),
      });
    return { token: data + "." + signer.sign(bytes(data)), spki: Base64Url.encode(signer.spki) };
  };
  if (url.pathname === "/keys" && request.method === "GET")
    return Response.json(await mint("t3-relay-key-manifest+jwt", {}), { headers });
  if (url.pathname !== "/attest") return deny();
  // oxlint-disable-next-line effecttsgo/global-date -- Worker clock sampled once for both assertion validation and issuance.
  const now = Math.floor(Date.now() / 1000);
  const identity = await verifyAccess(request, env, now);
  if (!identity) return deny();
  const signed = await verifySignedRequest(url.searchParams.get("req") ?? "", env, now);
  if (!signed) return deny("This sign-in request is invalid or expired. Start again from the app.");
  const { envId, origin, nonce, jkt, device, callback, envKeyThumbprint } = signed;
  if (new URL(origin).origin !== origin || !["http:", "https:"].includes(new URL(origin).protocol))
    return deny();
  if (!isAllowedCallback(origin, callback, env))
    return deny(
      "The app or page that asked for this sign-in is not allowed to receive it. Ask the person who runs this machine.",
    );
  if (
    !/^[\w-]{43}$/u.test(jkt) ||
    !/^[\w-]{43}$/u.test(nonce) ||
    !/^[\p{L}\p{N} ._()-]{1,64}$/u.test(device)
  )
    return deny();
  const cookieName = "__Host-z3-confirm";
  const binding = (csrf: string) =>
    digest(JSON.stringify([csrf, identity.sub, identity.email, url.href]));
  if (request.method === "GET") {
    const csrf = Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
    return new Response(
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Confirm Z3 sign-in</title><h1>Confirm Z3 sign-in</h1><p>Sign in as <b>${escape(identity.email)}</b> to <b>${escape(origin)}</b> on <b>${escape(device)}</b>.</p><p>Only continue if you requested this sign-in.</p><form method="post"><input type="hidden" name="csrf" value="${csrf}"><button>Confirm sign-in</button></form></html>`,
      {
        headers: {
          ...headers,
          "content-security-policy":
            headers["content-security-policy"] +
            " " +
            (callback === "z3://attest" ? "z3:" : new URL(callback).origin),
          "content-type": "text/html; charset=utf-8",
          "set-cookie": `${cookieName}=${await binding(csrf)}; Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Strict`,
        },
      },
    );
  }
  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== url.origin ||
    request.headers.get("content-type") !== "application/x-www-form-urlencoded" ||
    Number(request.headers.get("content-length")) > 256
  )
    return deny();
  const csrf = new URLSearchParams(await request.text()).get("csrf");
  if (
    !csrf ||
    !request.headers
      .get("cookie")
      ?.split(/;\s*/u)
      .includes(cookieName + "=" + (await binding(csrf)))
  )
    return deny();
  const { token } = await mint(EMAIL_ATTESTATION_TYP, {
    ...identity,
    aud: "env:" + envId,
    env_key: envKeyThumbprint,
    nonce,
    cnf: { jkt },
    iat: now,
    exp: now + 60,
  });
  const target = new URL(callback);
  target.hash = new URLSearchParams({ emailJwt: token, nonce }).toString();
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
  fetch: (request: Request, env: Bindings) => handle(request, env).catch(() => deny()),
};
