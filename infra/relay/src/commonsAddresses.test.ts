// oxlint-disable effecttsgo/node-builtin-import -- D1 is SQLite. This runs the real statements.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import {
  ADDRESS_CLAIM_TYP,
  ADDRESS_POLL_TYP,
  isServiceAddress,
} from "@t3tools/shared/commonsAddress";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import worker, { type Bindings } from "./commonsAddresses.ts";

const SERVICE = "https://addresses.example";
const ATTESTER = "https://auth.example.com";
const now = 1_800_000_000;
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const sha256 = async (value: string) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(value))).toString("base64url");

const ES256 = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
const newSigner = () => crypto.subtle.generateKey(ES256, true, ["sign", "verify"]);
const signer = await newSigner();
/** The sign-in service, emailAttester.ts: what its next token says, and what it was sent. */
const service = {
  claims: {} as Record<string, unknown>,
  key: signer.privateKey,
  answer: undefined as (() => Response | Promise<Response>) | undefined,
  exchanges: [] as URLSearchParams[],
};
const signIn = async (path: string, init?: RequestInit) => {
  // As the Workers runtime does. Node allows it.
  if (init?.redirect !== "manual") throw new TypeError("Invalid redirect value");
  expect(init.signal).toBeInstanceOf(AbortSignal);
  if (path === "/jwks")
    return Response.json({
      keys: [{ ...(await crypto.subtle.exportKey("jwk", signer.publicKey)), kid: "key" }],
    });
  expect([path, init.method]).toEqual(["/token", "POST"]);
  service.exchanges.push(init.body as URLSearchParams);
  if (service.answer) return service.answer();
  const data = `${encoded({ alg: "ES256", kid: "key" })}.${encoded(service.claims)}`;
  const signature = await crypto.subtle.sign(ES256, service.key, Buffer.from(data));
  return Response.json({ id_token: `${data}.${Buffer.from(signature).toString("base64url")}` });
};

const newKeys = () =>
  crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ]) as Promise<CryptoKeyPair>;
const spkiOf = async ({ publicKey }: CryptoKeyPair) =>
  Buffer.from(await crypto.subtle.exportKey("spki", publicKey)).toString("base64url");

/** Cloudflare's side, with what exists there. */
const cloudflare = {
  tunnels: new Map<string, { name: string; secret: string }>(),
  records: new Map<string, string>(),
  isDown: false,
  beforeRecord: async () => {},
  beforeToken: async () => {},
  beforeDisconnect: async () => {},
};
let env: Bindings;

beforeEach(async () => {
  vi.spyOn(Date, "now").mockReturnValue(now * 1000);
  cloudflare.tunnels.clear();
  cloudflare.records.clear();
  cloudflare.isDown = false;
  cloudflare.beforeRecord = async () => {};
  cloudflare.beforeToken = async () => {};
  cloudflare.beforeDisconnect = async () => {};
  service.exchanges = [];
  const db = new NodeSqlite.DatabaseSync(":memory:");
  db.exec(
    NodeFS.readFileSync(
      new URL("../migrations/commons-addresses/0001_addresses.sql", import.meta.url),
      "utf8",
    ),
  );
  const prepare = (sql: string) => {
    let values: Array<string | number | null> = [];
    const statement = {
      bind: (...given: Array<string | number | null>) => {
        values = given;
        return statement;
      },
      first: async () => db.prepare(sql).get(...values) ?? null,
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
    };
    return statement;
  };
  env = {
    DB: {
      prepare,
      batch: (all: ReadonlyArray<{ run: () => Promise<unknown> }>) =>
        Promise.all(all.map((statement) => statement.run())),
    } as unknown as D1Database,
    CLAIM_LIMIT: { limit: async () => ({ success: true }) },
    POLL_LIMIT: { limit: async () => ({ success: true }) },
    SERVICE_ORIGIN: SERVICE,
    ATTESTER_ORIGIN: ATTESTER,
    ABUSE_EMAIL: "abuse@example.com",
    CLOUDFLARE_ACCOUNT_ID: "account",
    CLOUDFLARE_ZONE_ID: "zone",
    CLOUDFLARE_API_TOKEN: "token",
    MAX_PER_PERSON: "2",
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === ATTESTER) return signIn(url.pathname, init);
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    const [kind, id, part] = url.pathname
      .replace(/^\/client\/v4\/(accounts\/account|zones\/zone)\//u, "")
      .split("/");
    const ok = (result: unknown) => Response.json({ success: true, result });
    if (kind === "dns_records") {
      if (cloudflare.isDown) return new Response("down", { status: 500 });
      if (method === "GET") {
        const name = url.searchParams.get("name") ?? "";
        const content = cloudflare.records.get(name);
        return ok(content === undefined ? [] : [{ id: name, name, content }]);
      }
      if (method === "DELETE") {
        cloudflare.records.delete(id ?? "");
        return ok({});
      }
      await cloudflare.beforeRecord();
      cloudflare.records.set(body.name, body.content);
      return ok({});
    }
    if (method === "GET" && id === undefined)
      return ok(
        [...cloudflare.tunnels]
          .map(([tunnel, { name }]) => ({ id: tunnel, name }))
          .filter(({ name }) => name === url.searchParams.get("name")),
      );
    if (method === "POST") {
      const tunnel = `tunnel-${cloudflare.tunnels.size}`;
      cloudflare.tunnels.set(tunnel, { name: body.name, secret: "first" });
      return ok({ id: tunnel });
    }
    const tunnel = cloudflare.tunnels.get(id ?? "");
    if (tunnel === undefined) return new Response("missing", { status: 404 });
    if (part === "token") {
      await cloudflare.beforeToken();
      return ok(`${id}.${tunnel.secret}`);
    }
    if (part === "connections") await cloudflare.beforeDisconnect();
    if (method === "PATCH") tunnel.secret = body.tunnel_secret;
    if (method === "DELETE" && part === undefined) cloudflare.tunnels.delete(id ?? "");
    return ok({});
  });
});
afterEach(() => vi.restoreAllMocks());

const call = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(`${SERVICE}${path}`, init), env, { waitUntil: () => {} });
async function signed(keys: CryptoKeyPair, typ: string, payload: object, signer = keys) {
  const data =
    encoded({ alg: "EdDSA", typ }) +
    "." +
    encoded({ aud: SERVICE, envKey: await spkiOf(keys), iat: now, exp: now + 120, ...payload });
  const signature = await crypto.subtle.sign("Ed25519", signer.privateKey, Buffer.from(data));
  return `${data}.${Buffer.from(signature).toString("base64url")}`;
}
async function open(keys: CryptoKeyPair) {
  const body = await signed(keys, ADDRESS_CLAIM_TYP, { machine: "box" });
  const response = await call("/claims", { method: "POST", body });
  return (await response.json()) as { claim: string; code: string; url: string };
}
async function poll(keys: CryptoKeyPair, claim: string) {
  const body = await signed(keys, ADDRESS_POLL_TYP, { claim });
  return (await (await call("/claims/poll", { method: "POST", body })).json()) as {
    state: string;
    origin: string;
    token: string;
  };
}
/** The browser's way to the sign-in service, and what it is asked there. */
async function visit(claim: string) {
  const response = await call(`/claim/${claim}`, { method: "POST", headers: { origin: SERVICE } });
  const url = new URL(response.headers.get("location")!);
  expect(url.origin + url.pathname).toBe(`${ATTESTER}/authorize`);
  return {
    request: Object.fromEntries(url.searchParams),
    cookie: response.headers.get("set-cookie")!.split(";")[0]!,
  };
}
const claimsFor = (request: Record<string, string>, email: string) => ({
  iss: ATTESTER,
  aud: request.client_id,
  sub: "email:x",
  nonce: request.nonce,
  email,
  email_verified: true,
  iat: now,
  exp: now + 300,
});
/** Comes back with a code that the service swaps for these claims. */
const finish = (
  cookie: string,
  claims: Record<string, unknown>,
  returned: Record<string, string | undefined>,
  origin = SERVICE,
) => {
  service.claims = claims;
  return call("/sign-in", {
    method: "POST",
    headers: { origin, ...(cookie === "" ? {} : { cookie }) },
    body: new URLSearchParams({ state: returned.state ?? "", code: "code" }),
  });
};
async function approve(claim: string, email = "a@example.com") {
  const { request, cookie } = await visit(claim);
  return finish(cookie, claimsFor(request, email), request);
}

it("gives an approved commons an address, and a renewed key that ends the old one", async () => {
  const keys = await newKeys();
  const { claim, code, url } = await open(keys);
  expect(await (await call(new URL(url).pathname)).text()).toContain(code);
  expect((await poll(keys, claim)).state).toBe("waiting");
  expect((await approve(claim)).status).toBe(200);
  const first = await poll(keys, claim);
  expect(isServiceAddress(first.origin, SERVICE)).toBe(true);
  expect(cloudflare.records.get(new URL(first.origin).host)).toBe("tunnel-0.cfargotunnel.com");
  // Only the machine that asked may collect it, and it is approved once.
  expect((await poll(await newKeys(), claim)).state).toBe("refused");
  expect((await call(`/claim/${claim}`)).status).toBe(410);

  const stolen = await open(keys);
  expect((await approve(stolen.claim, "other@example.com")).status).toBe(403);
  expect((await poll(keys, stolen.claim)).state).toBe("refused");
  expect((await poll(keys, claim)).token).toBe(first.token);

  const again = await open(keys);
  expect((await approve(again.claim)).status).toBe(200);
  const renewed = await poll(keys, again.claim);
  expect(renewed.origin).toBe(first.origin);
  expect(renewed.token).not.toBe(first.token);
  // The claim before it would otherwise hand out the new token to someone who left.
  expect((await poll(keys, claim)).state).toBe("refused");

  await env.DB.prepare("UPDATE addresses SET state = 'off'").run();
  expect((await poll(keys, again.claim)).state).toBe("refused");
  expect((await approve((await open(keys)).claim)).status).toBe(403);
});

it("never gives a renewed token to an earlier claim", async () => {
  const keys = await newKeys();
  const earlier = await open(keys);
  await approve(earlier.claim);
  expect((await poll(keys, earlier.claim)).state).toBe("approved");

  // The renewal breaks off after the token changed.
  const failing = await open(keys);
  cloudflare.beforeDisconnect = () => Promise.reject(new Error("down"));
  expect((await approve(failing.claim)).status).toBe(503);
  expect(cloudflare.tunnels.get("tunnel-0")?.secret).not.toBe("first");
  expect((await poll(keys, earlier.claim)).state).toBe("refused");
  cloudflare.beforeDisconnect = async () => {};
  expect((await approve(failing.claim)).status).toBe(200);

  // The renewal happens while a poll waits for Cloudflare.
  const next = await open(keys);
  cloudflare.beforeToken = async () => {
    cloudflare.beforeToken = async () => {};
    expect((await approve(next.claim)).status).toBe(200);
  };
  expect((await poll(keys, failing.claim)).state).toBe("refused");
  expect((await poll(keys, next.claim)).state).toBe("approved");
});

it("leaves nothing behind when an address is turned off while it is made", async () => {
  cloudflare.beforeRecord = async () => {
    await env.DB.prepare("UPDATE addresses SET state = 'off'").run();
  };
  const keys = await newKeys();
  const { claim } = await open(keys);
  expect((await approve(claim)).status).toBe(403);
  expect((await poll(keys, claim)).state).toBe("refused");
  expect([cloudflare.records.size, cloudflare.tunnels.size]).toEqual([0, 0]);
});

it("does one approval at a time, and lets one that broke off be repeated", async () => {
  const keys = await newKeys();
  const { claim } = await open(keys);
  await env.DB.prepare("UPDATE claims SET busy_until = ?")
    .bind(now + 60)
    .run();
  const other = await open(keys);
  expect((await approve(other.claim)).status).toBe(409);
  await env.DB.prepare("UPDATE claims SET busy_until = ?").bind(now).run();
  expect((await approve(claim)).status).toBe(200);
});

it("refuses a claim or an approval that someone else could have made", async () => {
  const keys = await newKeys();
  const forged = await signed(keys, ADDRESS_CLAIM_TYP, { machine: "box" }, await newKeys());
  expect((await call("/claims", { method: "POST", body: forged })).status).toBe(403);
  const spelled = await signed(keys, ADDRESS_CLAIM_TYP, {
    machine: "box",
    envKey: `${await spkiOf(keys)}=`,
  });
  expect((await call("/claims", { method: "POST", body: spelled })).status).toBe(403);
  const markup = await signed(keys, ADDRESS_CLAIM_TYP, { machine: "<b>" });
  expect((await call("/claims", { method: "POST", body: markup })).status).toBe(403);

  const { claim } = await open(keys);
  const { request, cookie } = await visit(claim);
  const good = claimsFor(request, "a@example.com");
  // A page of another commons is the same site, so only the origin tells them apart.
  const sibling = "https://calm-otter-100.addresses.example";
  expect((await finish(cookie, good, request, sibling)).status).toBe(403);
  // Another browser, which did not start this, or one that lost its cookie.
  const other = await visit(claim);
  expect((await finish(other.cookie, good, request)).status).toBe(403);
  expect((await finish("", good, request)).status).toBe(410);
  for (const state of ["", "x", request.nonce]) {
    expect((await finish(cookie, good, { state })).status).toBe(403);
  }
  // None of them got as far as the sign-in service.
  expect(service.exchanges).toEqual([]);

  for (const change of [
    { iss: "https://other.example.com" },
    // A token that a commons got for itself.
    { aud: "https://commons.example.com" },
    { aud: [SERVICE, "https://commons.example.com"] },
    { nonce: other.request.nonce },
    { nonce: undefined },
    { exp: now },
    { iat: now + 61 },
    { email_verified: false },
    { email_verified: undefined },
    { email: "A@example.com" },
    { email: undefined },
  ])
    expect((await finish(cookie, { ...good, ...change }, request)).status).toBe(403);
  service.key = (await newSigner()).privateKey;
  expect((await finish(cookie, good, request)).status).toBe(403);
  service.key = signer.privateKey;
  for (const answer of [
    () => Response.json({ error: "invalid_grant" }, { status: 400 }),
    () => new Response(null, { status: 302, headers: { location: SERVICE } }),
    () => Response.json({ id_token: "a.b" }),
    () => new Response("a".repeat(65_537)),
    () => Promise.reject(new Error("down")),
  ]) {
    service.answer = answer;
    expect((await finish(cookie, good, request)).status).toBe(403);
  }
  service.answer = undefined;
  expect(cloudflare.tunnels.size).toBe(0);
  const edge = { ...good, exp: now + 1, iat: now + 60 };
  expect((await finish(cookie, edge, request)).status).toBe(200);
});

it("asks the sign-in service as an ordinary client, and can be cancelled there", async () => {
  const keys = await newKeys();
  const { claim } = await open(keys);
  const { request, cookie } = await visit(claim);
  const redirect_uri = `${SERVICE}/sign-in`;
  expect(request).toMatchObject({
    response_type: "code",
    client_id: SERVICE,
    redirect_uri,
    scope: "openid email",
    code_challenge_method: "S256",
  });
  const secret = cookie.split(".")[1]!;
  for (const shown of Object.values(request)) expect(shown).not.toContain(secret);

  // The strict cookie is missing here, so the page only passes on what it was given.
  const back = await call(`/sign-in?${new URLSearchParams({ state: `"><b>`, code: "a&b" })}`);
  const html = await back.text();
  expect(html).toContain(`name="state" value="&quot;&gt;&lt;b&gt;"`);
  expect(html).toContain(`name="code" value="a&amp;b"`);
  expect(html).toContain(`<form method="post" action="/sign-in">`);

  const cancelled = await call("/sign-in", {
    method: "POST",
    headers: { origin: SERVICE, cookie },
    body: new URLSearchParams({ state: request.state!, error: "access_denied", code: "" }),
  });
  expect(cancelled.status).toBe(403);
  expect(await cancelled.text()).toContain("You cancelled the sign-in");
  expect(service.exchanges).toEqual([]);
  expect((await poll(keys, claim)).state).toBe("waiting");

  expect((await finish(cookie, claimsFor(request, "a@example.com"), request)).status).toBe(200);
  const [exchange] = service.exchanges.map((form) => Object.fromEntries(form));
  expect(exchange).toMatchObject({
    grant_type: "authorization_code",
    code: "code",
    client_id: SERVICE,
    redirect_uri,
  });
  const verifier = exchange!.code_verifier!;
  expect(await sha256(verifier)).toBe(request.code_challenge);
  expect(new Set([verifier, request.state, request.nonce, secret]).size).toBe(4);
});

it("keeps to the number of addresses, and goes on after Cloudflare failed", async () => {
  cloudflare.isDown = true;
  const keys = await newKeys();
  const { claim } = await open(keys);
  expect((await approve(claim)).status).toBe(503);
  expect((await poll(keys, claim)).state).toBe("waiting");
  cloudflare.isDown = false;
  expect((await approve(claim)).status).toBe(200);
  expect(cloudflare.tunnels.size).toBe(1);

  // Both at once, with one place left.
  const claims = [await open(await newKeys()), await open(await newKeys())];
  const statuses = await Promise.all(claims.map((each) => approve(each.claim)));
  expect(statuses.map(({ status }) => status).sort()).toEqual([200, 403]);
  await env.DB.prepare("INSERT INTO limits VALUES ('a@example.com', 3)").run();
  expect((await approve((await open(await newKeys())).claim)).status).toBe(200);
});
