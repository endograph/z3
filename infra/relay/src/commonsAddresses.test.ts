// oxlint-disable effecttsgo/node-builtin-import -- D1 is SQLite. This runs the real statements.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import {
  ADDRESS_CLAIM_TYP,
  ADDRESS_POLL_TYP,
  isServiceAddress,
} from "@t3tools/shared/commonsAddress";
import { EMAIL_ATTESTATION_TYP } from "@t3tools/shared/emailAttestation";
import { memberPqcSigner } from "@t3tools/shared/memberPqc";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import worker, { type Bindings } from "./commonsAddresses.ts";

const SERVICE = "https://addresses.example";
const ATTESTER = "https://auth.example.com";
const now = 1_800_000_000;
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const decoded = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());

const attester = memberPqcSigner(Buffer.alloc(32, 3).toString("base64url"));
const kid = Buffer.from(
  await crypto.subtle.digest("SHA-256", Buffer.from(JSON.stringify(attester.jwk))),
).toString("base64url");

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
  const own = await newKeys();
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
    ATTESTER_PUBLIC_KEY: `-----BEGIN PUBLIC KEY-----\n${Buffer.from(attester.spki).toString("base64")}\n-----END PUBLIC KEY-----`,
    REQUEST_KEY: Buffer.from(await crypto.subtle.exportKey("pkcs8", own.privateKey)).toString(
      "base64url",
    ),
    ABUSE_EMAIL: "abuse@example.com",
    CLOUDFLARE_ACCOUNT_ID: "account",
    CLOUDFLARE_ZONE_ID: "zone",
    CLOUDFLARE_API_TOKEN: "token",
    MAX_PER_PERSON: "2",
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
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
/** The browser's way to the sign-in service. */
async function visit(claim: string) {
  const response = await call(`/claim/${claim}`, { method: "POST", headers: { origin: SERVICE } });
  const request = decoded(
    new URL(response.headers.get("location")!).searchParams.get("req")!.split(".")[1]!,
  );
  return { request, cookie: response.headers.get("set-cookie")!.split(";")[0]! };
}
/** What the sign-in service answers for a request, as emailAttester.ts does. */
async function attest(request: Record<string, string>, email: string, changes: object = {}) {
  const envKey = Buffer.from(request.envKey!, "base64url");
  const data =
    encoded({ alg: "ML-DSA-65", typ: EMAIL_ATTESTATION_TYP, kid }) +
    "." +
    encoded({
      iss: ATTESTER,
      aud: `env:${request.envId}`,
      env_key: Buffer.from(await crypto.subtle.digest("SHA-256", envKey)).toString("base64url"),
      email,
      nonce: request.nonce,
      cnf: { jkt: request.jkt },
      iat: now,
      exp: now + 300,
      ...changes,
    });
  return `${data}.${attester.sign(Buffer.from(data))}`;
}
const finish = (cookie: string, token: string, origin = SERVICE) =>
  call("/pair", {
    method: "POST",
    headers: { origin, cookie },
    body: new URLSearchParams({ emailJwt: token }),
  });
async function approve(claim: string, email = "a@example.com") {
  const { request, cookie } = await visit(claim);
  return finish(cookie, await attest(request, email));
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
  const good = await attest(request, "a@example.com");
  // A page of another commons is the same site, so only the origin tells them apart.
  expect((await finish(cookie, good, "https://calm-otter-100.addresses.example")).status).toBe(403);
  // Another browser, which did not start this.
  const other = await visit(claim);
  expect((await finish(other.cookie, good)).status).toBe(403);
  // A commons that names itself like this service gets a proof with its own key in it.
  const theirs = { ...request, envKey: await spkiOf(await newKeys()) };
  for (const token of [
    await attest(theirs, "a@example.com"),
    await attest(request, "a@example.com", { exp: now }),
    await attest(request, "a@example.com", { aud: "env:other" }),
    `${good.slice(0, -8)}AAAAAAAA`,
  ])
    expect((await finish(cookie, token)).status).toBe(403);
  expect(cloudflare.tunnels.size).toBe(0);
  expect((await finish(cookie, good)).status).toBe(200);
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
