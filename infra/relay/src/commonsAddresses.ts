/**
 * Hands out public addresses such as https://quiet-otter-482.onz3.app, each with a Cloudflare Tunnel
 * of its own. A commons asks with its key, and someone the sign-in service lists approves in a
 * browser. See ../commons-addresses.md. Traffic to an address never passes through this Worker.
 */
import { NormalizedEmail } from "@t3tools/contracts/multiplayer";
import {
  ADDRESS_CLAIM_SECONDS,
  ADDRESS_CLAIM_TYP,
  ADDRESS_POLL_TYP,
  type AddressAnswer,
  MACHINE_NAME,
} from "@t3tools/shared/commonsAddress";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { randomAddressName } from "./commonsNames.ts";
import {
  type CloudflareAccess,
  ensureRecord,
  ensureTunnel,
  removeAddress,
  replaceToken,
  tunnelToken,
} from "./commonsTunnels.ts";
import { escape, messagePage, page } from "./signInPage.ts";

export interface Bindings extends CloudflareAccess {
  DB: D1Database;
  CLAIM_LIMIT: RateLimit;
  POLL_LIMIT: RateLimit;
  /** Where this Worker answers. Addresses are names below it. */
  SERVICE_ORIGIN: string;
  /** The sign-in service, emailAttester.ts. This Worker is its client SERVICE_ORIGIN. */
  ATTESTER_ORIGIN: string;
  ABUSE_EMAIL: string;
  MAX_PER_PERSON?: string;
}

type Context = Pick<ExecutionContext, "waitUntil">;

interface Claim {
  readonly id: string;
  readonly env_key: string;
  readonly machine: string;
  readonly code: string;
  readonly state: "pending" | "approved" | "refused";
  readonly expires_at: number;
}
interface Address {
  readonly name: string;
  readonly email: string;
  readonly state: "creating" | "active" | "off";
  readonly tunnel_id: string | null;
}

const COOKIE = "__Host-z3-claim";
/** How long the machine can still collect what was approved, also after it was restarted. */
const COLLECT_SECONDS = 60 * 60;
/** Longer than the calls to Cloudflare in one approval can take. */
const BUSY_SECONDS = 2 * 60;

const bytes = (value: string) => new TextEncoder().encode(value);
const digest = async (value: string | Uint8Array<ArrayBuffer>) =>
  Base64Url.encode(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", typeof value === "string" ? bytes(value) : value),
    ),
  );
const random = (length: number) => Base64Url.encode(crypto.getRandomValues(new Uint8Array(length)));
const parse = <A>(schema: Schema.Codec<A, unknown>, part: string) =>
  Schema.decodeUnknownSync(schema)(JSON.parse(Result.getOrThrow(Base64Url.decodeString(part))));

const HostHeader = Schema.Struct({ alg: Schema.Literal("EdDSA"), typ: Schema.String });
const hostClaims = { aud: Schema.String, envKey: Schema.String, iat: Schema.Int, exp: Schema.Int };
const ClaimRequest = Schema.Struct({
  ...hostClaims,
  machine: Schema.String.check(Schema.isPattern(MACHINE_NAME)),
});
const PollRequest = Schema.Struct({ ...hostClaims, claim: Schema.String });
const decodeTokens = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ id_token: Schema.String })),
);
const decodeKeys = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      keys: Schema.Array(
        Schema.Struct({
          kid: Schema.String,
          kty: Schema.String,
          crv: Schema.String,
          x: Schema.String,
          y: Schema.String,
        }),
      ),
    }),
  ),
);
const IdHeader = Schema.Struct({ alg: Schema.Literal("ES256"), kid: Schema.String });
const IdClaims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.String,
  nonce: Schema.String,
  email: NormalizedEmail,
  email_verified: Schema.Literal(true),
  iat: Schema.Int,
  exp: Schema.Int,
});

const headers = {
  "cache-control": "no-store",
  // Not `no-referrer`: browsers would then send our forms with `Origin: null`.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "strict-transport-security": "max-age=63072000",
};
const send = (response: Response) => {
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
};
const message = async (status: number, title: string, detail: string) =>
  send(await messagePage(status, title, detail));
const gone = () =>
  message(410, "This link has expired", "Start again on the machine. It prints a new link.");
const answer = (status: number, body: AddressAnswer) => send(Response.json(body, { status }));

async function readBody(message: Request | Response, limit: number) {
  const reader = message.body?.getReader();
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

/** What a machine asks, if the key it names signed it just now. Undefined otherwise. */
async function readSigned<A extends { aud: string; envKey: string; iat: number; exp: number }>(
  token: string | undefined,
  typ: string,
  schema: Schema.Codec<A, unknown>,
  env: Bindings,
  now: number,
): Promise<A | undefined> {
  try {
    const parts = token?.split(".");
    if (parts?.length !== 3) return undefined;
    const [head, body, signature] = parts as [string, string, string];
    if (parse(HostHeader, head).typ !== typ) return undefined;
    const claims = parse(schema, body);
    if (
      claims.aud !== env.SERVICE_ORIGIN ||
      claims.iat > now + 60 ||
      claims.exp <= now ||
      claims.exp > claims.iat + 300
    )
      return undefined;
    const spki = new Uint8Array(Result.getOrThrow(Base64Url.decode(claims.envKey)));
    // Another spelling of the same key would pass for another commons.
    if (Base64Url.encode(spki) !== claims.envKey) return undefined;
    const key = await crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
    const signed = new Uint8Array(Result.getOrThrow(Base64Url.decode(signature)));
    return (await crypto.subtle.verify("Ed25519", key, signed, bytes(`${head}.${body}`)))
      ? claims
      : undefined;
  } catch {
    return undefined;
  }
}

/** What ties a sign-in to the browser that opened the claim: only that browser has the secret. */
const attemptOf = async (secret: string) => ({
  state: await digest(`state.${secret}`),
  nonce: await digest(`nonce.${secret}`),
  verifier: await digest(`verifier.${secret}`),
});
const returnAddress = (env: Bindings) => `${env.SERVICE_ORIGIN}/sign-in`;

async function signInUrl(secret: string, env: Bindings) {
  const { state, nonce, verifier } = await attemptOf(secret);
  const url = new URL("/authorize", env.ATTESTER_ORIGIN);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: env.SERVICE_ORIGIN,
    redirect_uri: returnAddress(env),
    scope: "openid email",
    state,
    nonce,
    code_challenge: await digest(verifier),
    code_challenge_method: "S256",
  }).toString();
  return url.href;
}

/** The sign-in service's answer, bounded in time and size. Throws on anything but success. */
async function askSignIn(path: string, env: Bindings, body?: URLSearchParams) {
  // oxlint-disable-next-line effecttsgo/global-fetch -- Standalone Worker uses the Cloudflare Fetch API.
  const response = await fetch(new URL(path, env.ATTESTER_ORIGIN).href, {
    ...(body === undefined ? {} : { method: "POST", body }),
    // Refused below, as it is not `ok`. Workers throw on "error", which Node allows.
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("The sign-in service refused");
  return readBody(response, 65_536);
}

/** The email the sign-in service vouches for, to this service and this browser. */
async function readEmail(code: string, secret: string, env: Bindings, now: number) {
  try {
    const { nonce, verifier } = await attemptOf(secret);
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: env.SERVICE_ORIGIN,
      redirect_uri: returnAddress(env),
      code_verifier: verifier,
    });
    const parts = decodeTokens(await askSignIn("/token", env, form)).id_token.split(".");
    if (parts.length !== 3) return undefined;
    const [head, body, signature] = parts as [string, string, string];
    const { kid } = parse(IdHeader, head);
    const jwk = decodeKeys(await askSignIn("/jwks", env)).keys.find((each) => each.kid === kid);
    if (jwk === undefined) return undefined;
    const ES256 = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("jwk", jwk, ES256, false, ["verify"]);
    const signed = new Uint8Array(Result.getOrThrow(Base64Url.decode(signature)));
    if (!(await crypto.subtle.verify(ES256, key, signed, bytes(`${head}.${body}`))))
      return undefined;
    const claims = parse(IdClaims, body);
    return claims.iss === env.ATTESTER_ORIGIN &&
      claims.aud === env.SERVICE_ORIGIN &&
      claims.nonce === nonce &&
      // `now` is from before the exchange, which may take a while.
      claims.iat <= now + 60 &&
      claims.exp > now
      ? claims.email
      : undefined;
  } catch {
    return undefined;
  }
}

const findClaim = (env: Bindings, id: string) =>
  env.DB.prepare("SELECT * FROM claims WHERE id = ?").bind(id).first<Claim>();
const findAddress = (env: Bindings, envKey: string) =>
  env.DB.prepare("SELECT * FROM addresses WHERE env_key = ?").bind(envKey).first<Address>();
const hostOf = (env: Bindings, name: string) => `${name}.${new URL(env.SERVICE_ORIGIN).host}`;

/** Takes a free name, unless this person has as many as they may. */
async function reserve(claim: Claim, email: string, env: Bindings, now: number) {
  const max = Number(env.MAX_PER_PERSON ?? "3");
  for (let attempt = 0; attempt < 10; attempt++) {
    // One statement, so that two approvals at once cannot both take the last place.
    const { meta } = await env.DB.prepare(
      `INSERT INTO addresses (name, email, env_key, machine, state, created_at)
       SELECT ?1, ?2, ?3, ?4, 'creating', ?5
       WHERE (SELECT count(*) FROM addresses WHERE email = ?2 AND state <> 'off')
         < coalesce((SELECT max_addresses FROM limits WHERE email = ?2), ?6)
       ON CONFLICT (name) DO NOTHING`,
    )
      .bind(randomAddressName(), email, claim.env_key, claim.machine, now, max)
      .run();
    if (meta.changes === 1) return true;
    const taken = await env.DB.prepare(
      `SELECT count(*) >= coalesce((SELECT max_addresses FROM limits WHERE email = ?1), ?2) AS full
       FROM addresses WHERE email = ?1 AND state <> 'off'`,
    )
      .bind(email, max)
      .first<{ full: number }>();
    if (taken?.full === 1) return false;
  }
  throw new Error("No free name");
}

const refuse = async (claim: Claim, env: Bindings, title: string, detail: string) => {
  await env.DB.prepare("UPDATE claims SET state = 'refused' WHERE id = ?").bind(claim.id).run();
  return message(403, title, detail);
};
const TURNED_OFF = "The address of this commons was turned off.";

async function approve(claim: Claim, email: string, env: Bindings, now: number) {
  // One approval at a time for a commons. One that stopped halfway can be repeated after a while.
  // The claim must outlive it, or a renewal would end the old token with nobody left to collect.
  const { meta } = await env.DB.prepare(
    `UPDATE claims SET busy_until = ?1, expires_at = max(expires_at, ?1) WHERE id = ?2 AND state = 'pending' AND expires_at > ?3
     AND NOT EXISTS (SELECT 1 FROM claims WHERE env_key = ?4 AND busy_until > ?3)`,
  )
    .bind(now + BUSY_SECONDS, claim.id, now, claim.env_key)
    .run();
  if (meta.changes !== 1)
    return message(
      409,
      "Already being set up",
      "Look at the machine. If it still waits in two minutes, open its link again.",
    );
  try {
    let address = await findAddress(env, claim.env_key);
    if (address?.state === "off") return await refuse(claim, env, "Not approved", TURNED_OFF);
    if (address !== null && address.email !== email)
      return await refuse(
        claim,
        env,
        "Not approved",
        "Someone else set up the address of this commons, and only they can renew it.",
      );
    if (address === null) {
      if (!(await reserve(claim, email, env, now)))
        return await refuse(
          claim,
          env,
          "You have no addresses left",
          "Ask for another one, or use an address of your own for this commons.",
        );
      address = await findAddress(env, claim.env_key);
    }
    if (address === null) throw new Error("No address");
    const { name, state } = address;
    // Before the token changes: whoever knows an earlier claim must not collect the new one.
    await env.DB.prepare("DELETE FROM claims WHERE env_key = ? AND id <> ?")
      .bind(claim.env_key, claim.id)
      .run();
    const host = hostOf(env, name);
    const tunnelId = address.tunnel_id ?? (await ensureTunnel(env, `z3-${name}`));
    if (state === "active") {
      await replaceToken(env, tunnelId);
    } else {
      await env.DB.prepare("UPDATE addresses SET tunnel_id = ? WHERE name = ?")
        .bind(tunnelId, name)
        .run();
      await ensureRecord(env, host, tunnelId);
      const activated = await env.DB.prepare(
        "UPDATE addresses SET state = 'active' WHERE name = ? AND state = 'creating'",
      )
        .bind(name)
        .run();
      // Turned off meanwhile, perhaps before the record above existed.
      if (activated.meta.changes !== 1) {
        await removeAddress(env, host, `z3-${name}`);
        return await refuse(claim, env, "Not approved", TURNED_OFF);
      }
    }
    await env.DB.prepare("UPDATE claims SET state = 'approved', expires_at = ? WHERE id = ?")
      .bind(now + COLLECT_SECONDS, claim.id)
      .run();
    return message(
      200,
      state === "active" ? "The address is renewed" : "The address is ready",
      `${host} belongs to ${escape(claim.machine)}. You can close this page. The machine goes on by itself.`,
    );
  } catch {
    return message(
      503,
      "The address could not be set up",
      "Open the link from the machine again in a moment.",
    );
  } finally {
    // Another attempt goes on where this one stopped.
    await env.DB.prepare("UPDATE claims SET busy_until = 0 WHERE id = ?").bind(claim.id).run();
  }
}

async function claimPage(claim: Claim, env: Bindings) {
  const address = await findAddress(env, claim.env_key);
  const machine = escape(claim.machine);
  const [title, purpose] =
    address?.state === "active"
      ? [
          "Renew this address?",
          `<b>${machine}</b> asks for a new key to <b>${hostOf(env, address.name)}</b>. The key it has now stops working.`,
        ]
      : [
          "Give this commons an address?",
          `<b>${machine}</b> asks for a public web address in your name. Anyone on the internet can then reach its sign-in page.`,
        ];
  return send(
    await page(
      title,
      `<h1>${title}</h1><p>${purpose}</p><p>The machine shows the code <b>${claim.code}</b>. Only continue if you started this yourself and see the same code there. Whoever started it gets control of the address. <b>Never approve a link that someone sent you.</b></p><form method="post"><button>Continue and sign in</button></form>`,
      // The browser applies this to every redirect, and the sign-in may pass through other hosts.
      { formAction: "https:" },
    ),
  );
}

// The address holds the code, so it leaves the history too.
const RETURN_SCRIPT = `history.replaceState(null,"","/sign-in");document.querySelector("form").submit()`;

/**
 * Where the sign-in service sends the browser. The strict cookie does not come along from another
 * site, so this page sends what it was given on to itself.
 */
function returnPage(answer: URLSearchParams) {
  const fields = ["state", "code", "error"].map(
    (name) => `<input type="hidden" name="${name}" value="${escape(answer.get(name) ?? "")}">`,
  );
  return page(
    "Finishing",
    `<h1>Finishing</h1><p>This takes a few seconds. Continue here if nothing happens.</p><form method="post" action="/sign-in">${fields.join("")}<button>Continue</button></form>`,
    { script: RETURN_SCRIPT },
  );
}

/** Whom to count a request for. One person has a whole /64 of IPv6 addresses. */
function clientKey(request: Request) {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = ip.split("::");
  const groups = head.split(":");
  const rest = tail?.split(":") ?? [];
  const zeros = Array.from({ length: Math.max(0, 8 - groups.length - rest.length) }, () => "0");
  return [...groups, ...zeros, ...rest].slice(0, 4).join(":");
}

async function openClaim(request: Request, env: Bindings, now: number) {
  const { success } = await env.CLAIM_LIMIT.limit({ key: clientKey(request) });
  if (!success)
    return answer(429, { state: "refused", reason: "Too many requests. Wait a minute." });
  const asked = await readSigned(
    await readBody(request, 4096),
    ADDRESS_CLAIM_TYP,
    ClaimRequest,
    env,
    now,
  );
  if (asked === undefined)
    return answer(403, {
      state: "refused",
      reason: "The request is not valid. Check that the clock of this machine is right.",
    });
  const letters = "BCDFGHJKLMNPQRSTVWXZ";
  // 20 letters go 12 times into 240. Bytes above that would make some more likely.
  const drawn = [...crypto.getRandomValues(new Uint8Array(64))].filter((byte) => byte < 240);
  const code = drawn.slice(0, 8).map((byte) => letters[byte % 20]);
  const claim = {
    id: random(16),
    code: `${code.slice(0, 4).join("")}-${code.slice(4).join("")}`,
  };
  await env.DB.batch([
    env.DB.prepare("DELETE FROM claims WHERE expires_at <= ?").bind(now),
    env.DB.prepare(
      "INSERT INTO claims (id, env_key, machine, code, state, expires_at) VALUES (?, ?, ?, ?, 'pending', ?)",
    ).bind(claim.id, asked.envKey, asked.machine, claim.code, now + ADDRESS_CLAIM_SECONDS),
  ]);
  return send(
    Response.json({
      claim: claim.id,
      code: claim.code,
      url: `${env.SERVICE_ORIGIN}/claim/${claim.id}`,
    }),
  );
}

async function pollClaim(request: Request, env: Bindings, now: number) {
  const { success } = await env.POLL_LIMIT.limit({ key: clientKey(request) });
  if (!success) return answer(429, { state: "waiting" });
  const asked = await readSigned(
    await readBody(request, 4096),
    ADDRESS_POLL_TYP,
    PollRequest,
    env,
    now,
  );
  const claim = asked && (await findClaim(env, asked.claim));
  if (!claim || claim.env_key !== asked?.envKey || claim.expires_at <= now)
    return answer(410, { state: "refused", reason: "Nobody approved the request in time." });
  if (claim.state === "refused")
    return answer(403, { state: "refused", reason: "The request was not approved." });
  if (claim.state !== "approved") return answer(202, { state: "waiting" });
  const address = await findAddress(env, claim.env_key);
  if (address?.state !== "active" || address.tunnel_id === null)
    return answer(403, { state: "refused", reason: "The address was turned off." });
  const token = await tunnelToken(env, address.tunnel_id);
  // A renewal may have ended this claim and replaced the token since the check above.
  if ((await findClaim(env, claim.id)) === null)
    return answer(410, { state: "refused", reason: "The address was renewed meanwhile." });
  return answer(200, {
    state: "approved",
    origin: `https://${hostOf(env, address.name)}`,
    token,
  });
}

async function handle(request: Request, env: Bindings, context: Context): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== env.SERVICE_ORIGIN) return message(404, "Not found", "Check the address.");
  // oxlint-disable-next-line effecttsgo/global-date -- Standalone Worker reads its own clock.
  const now = Math.floor(Date.now() / 1000);
  const { method } = request;
  if (method === "POST" && url.pathname === "/claims") return openClaim(request, env, now);
  if (method === "POST" && url.pathname === "/claims/poll") return pollClaim(request, env, now);
  if (method === "GET" && url.pathname === "/")
    return message(
      200,
      "Addresses for shared Z3 machines",
      `Each name below ${escape(url.host)} leads to a machine that someone else runs. To report abuse, write to ${escape(env.ABUSE_EMAIL)} and name the address.`,
    );
  if (method === "GET" && url.pathname === "/sign-in")
    return send(await returnPage(url.searchParams));
  // The addresses we hand out are the same site as this page, so SameSite does not keep them out.
  if (method === "POST" && request.headers.get("origin") !== url.origin)
    return message(403, "Not allowed", "Open the link from the machine again.");
  if (method === "POST" && url.pathname === "/sign-in") {
    const cookie = request.headers
      .get("cookie")
      ?.split(/;\s*/u)
      .find((part) => part.startsWith(`${COOKIE}=`))
      ?.slice(COOKIE.length + 1);
    const [id, secret] = cookie?.split(".") ?? [];
    const returned = new URLSearchParams(await readBody(request, 16_384));
    const claim = id === undefined ? null : await findClaim(env, id);
    if (claim === null || secret === undefined) return gone();
    const failed = () =>
      message(403, "The sign-in did not work", "Open the link from the machine again.");
    // Before anything else of it counts: another site can send a browser here too.
    if (returned.get("state") !== (await attemptOf(secret)).state) return failed();
    if (returned.get("error") === "access_denied")
      return message(
        403,
        "Nothing was approved",
        "You cancelled the sign-in. To go on after all, open the link from the machine again.",
      );
    const code = returned.get("code");
    const email = code ? await readEmail(code, secret, env, now) : undefined;
    if (email === undefined) return failed();
    const approval = approve(claim, email, env, now);
    // Goes on when the tab is closed. Halfway through a renewal the old token is already useless.
    context.waitUntil(approval);
    const response = await approval;
    if (response.ok)
      response.headers.set(
        "set-cookie",
        `${COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`,
      );
    return response;
  }
  const id = /^\/claim\/([\w-]{22})$/u.exec(url.pathname)?.[1];
  if (id === undefined || (method !== "GET" && method !== "POST"))
    return message(404, "Not found", "Check the address.");
  const claim = await findClaim(env, id);
  if (claim === null || claim.state !== "pending" || claim.expires_at <= now) return gone();
  if (method === "GET") return claimPage(claim, env);
  const secret = random(32);
  return send(
    new Response(null, {
      status: 303,
      headers: {
        location: await signInUrl(secret, env),
        "set-cookie": `${COOKIE}=${id}.${secret}; Max-Age=${ADDRESS_CLAIM_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Strict`,
      },
    }),
  );
}

export default {
  fetch: (request: Request, env: Bindings, context: Context) =>
    handle(request, env, context).catch(() =>
      message(503, "Temporarily unavailable", "Try again in a moment."),
    ),
};
