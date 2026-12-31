import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { MemberId } from "@t3tools/contracts/multiplayer";
import { parseMemberGrant } from "@t3tools/shared/memberIdentity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import { recordShared } from "./MultiplayerStore.ts";
import {
  addGrant,
  admit,
  authorizeDeviceLink,
  bindActiveGrantPairing,
  enrollmentLink,
  provision,
  revokeGrants,
  revokeKey,
} from "./grants.ts";

const db = Sqlite.layerMemory.pipe(
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const key = "key:mldsa65:" + "A".repeat(64);
const identity = { email: "a+b@co.com", iss: "https://auth.example.com", sub: "sam" };
const input = parseMemberGrant("Sam=email:A+B@co.com;" + key);
const proof = { nonce: "nonce", exp: 300000 };
it.effect("consumes an invite only once and enforces both factors on every subsequent device", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* recordShared(sql);
    const id = MemberId.make("sam");
    yield* sql`INSERT INTO shared_members(id,name) VALUES(${id},'Sam')`;
    yield* addGrant(sql, id, input, "secret");
    const enroll = (additional: Partial<Parameters<typeof admit>[1]>) =>
      sql.withTransaction(admit(sql, { ...proof, ...additional }));
    expect(yield* Effect.flip(enroll({ key, identity }))).toMatchObject({
      _tag: "AdmissionDenied",
    });
    expect(yield* Effect.flip(enroll({ key, token: "secret" }))).toMatchObject({
      required: "email",
    });
    expect(yield* Effect.flip(enroll({ identity, token: "secret" }))).toMatchObject({
      required: "key",
    });
    expect(yield* Effect.flip(authorizeDeviceLink(sql, id))).toMatchObject({
      _tag: "AdmissionDenied",
    });
    const results = yield* Effect.forEach(
      ["a", "b"],
      (nonce) => Effect.option(enroll({ key, identity, nonce, token: "secret" })),
      { concurrency: 2 },
    );
    expect(results.map((r) => r._tag).sort()).toEqual(["None", "Some"]);
    // Once active, additional devices can be paired from an existing session or vouched hub.
    yield* authorizeDeviceLink(sql, id);
    expect(yield* Effect.flip(enroll({ key }))).toMatchObject({ required: "email" });
    expect(
      yield* Effect.flip(enroll({ key, identity: { ...identity, sub: "other" } })),
    ).toMatchObject({ _tag: "AdmissionDenied" });
    expect((yield* enroll({ key, identity })).memberId).toBe(id);
    // The owner moved to another sign-in service. Its word on the same email is theirs.
    const moved = { ...identity, iss: "https://login.example.com" };
    const other = { ...moved, email: "b@co.com" };
    expect(yield* Effect.flip(enroll({ key, nonce: "c", identity: other }))).toMatchObject({
      _tag: "AdmissionDenied",
    });
    const next = { ...moved, sub: "42" };
    expect((yield* enroll({ key, nonce: "c", identity: next })).memberId).toBe(id);
    expect(yield* Effect.flip(enroll({ key, nonce: "d", identity: moved }))).toMatchObject({
      _tag: "AdmissionDenied",
    });
    expect((yield* enroll({ key, nonce: "d", identity })).memberId).toBe(id);
    expect(yield* Effect.flip(enroll({ key, identity }))).toMatchObject({
      _tag: "AdmissionDenied",
    });
    expect(yield* sql`SELECT verified_email,verified_email_sub,state FROM shared_grants`).toEqual([
      { verified_email: identity.email, verified_email_sub: "sam", state: "active" },
    ]);
  }).pipe(Effect.provide(db)),
);
it.effect("preserves revoked grants and keys across CLI restarts", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* recordShared(sql);
    yield* provision(sql, [], [input]);
    const [row] = yield* sql<{ member_id: string }>`SELECT member_id FROM shared_grants`;
    yield* revokeGrants(sql, MemberId.make(row!.member_id));
    yield* provision(sql, [], [input, { ...input, name: "Renamed" }]);
    expect(yield* sql`SELECT state FROM shared_grants`).toEqual([{ state: "revoked" }]);
    expect(yield* sql`SELECT 1 FROM shared_grant_keys WHERE revoked_at IS NULL`).toEqual([]);
  }).pipe(Effect.provide(db)),
);

it.effect("rotates a lost invite without losing factors and retires a single key permanently", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* recordShared(sql);
    const id = MemberId.make("sam");
    const second = "key:es384:" + "B".repeat(64);
    yield* sql`INSERT INTO shared_members(id,name) VALUES(${id},'Sam')`;
    yield* addGrant(sql, id, { ...input, keys: [key, second] }, "old");
    expect(yield* Effect.isFailure(enrollmentLink(sql, id, false))).toBe(true);
    const token = (yield* enrollmentLink(sql, id, true))!.token;
    const use = (token: string) =>
      sql.withTransaction(admit(sql, { ...proof, token, key, identity }));
    expect(yield* Effect.isFailure(use("old"))).toBe(true);
    expect(
      yield* Effect.flip(sql.withTransaction(admit(sql, { ...proof, token, key }))),
    ).toMatchObject({ required: "email" });
    yield* use(token);
    // Active members fall through to ordinary device pairing instead of repeating enrollment.
    expect(yield* enrollmentLink(sql, id, false)).toBeUndefined();
    const removed = yield* sql.withTransaction(revokeKey(sql, id, key));
    expect(yield* sql.withTransaction(revokeKey(sql, id, key))).toEqual(removed);
    expect(yield* Effect.isFailure(sql.withTransaction(revokeKey(sql, id, second)))).toBe(true);
    const next = (key: string) =>
      sql.withTransaction(admit(sql, { ...proof, nonce: "another", key, identity }));
    expect(yield* Effect.isFailure(next(key))).toBe(true);
    expect((yield* next(second)).memberId).toBe(id);
  }).pipe(Effect.provide(db)),
);

it.effect("ties a pairing to the key behind it, so none outlives the key's removal", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* recordShared(sql);
    const [sam, kim] = [MemberId.make("sam"), MemberId.make("kim")];
    const [second, kims] = ["B", "C"].map((char) => "key:es384:" + char.repeat(64)) as [
      string,
      string,
    ];
    yield* sql`INSERT INTO shared_members(id,name) VALUES(${sam},'Sam'),(${kim},'Kim')`;
    yield* addGrant(sql, sam, { name: "Sam", email: null, keys: [key, second] });
    yield* addGrant(sql, kim, { name: "Kim", email: null, keys: [kims] });
    const expires = "2999-01-01T00:00:00.000Z";
    const bind = (pairing: string, keyId?: string) =>
      bindActiveGrantPairing(sql, sam, pairing, expires, keyId);
    const isRefused = (pairing: string, keyId?: string) => Effect.isFailure(bind(pairing, keyId));

    expect(yield* isRefused("pending", key)).toBe(true);
    yield* sql.withTransaction(admit(sql, { ...proof, key }));
    yield* bind("first", key);
    yield* bind("other", second);
    yield* bind("keyless");
    expect(yield* isRefused("unknown", "key:es384:" + "D".repeat(64))).toBe(true);
    expect(yield* isRefused("someone else's", kims)).toBe(true);

    const race = (name: string) =>
      Effect.forEach(
        Array.from({ length: 10 }, (_, index) => `${name} ${index}`),
        (pairing) => Effect.option(Effect.as(bind(pairing, key), pairing)),
        { concurrency: "unbounded" },
      );
    const [before, removed, after] = yield* Effect.all(
      [race("before"), sql.withTransaction(revokeKey(sql, sam, key)), race("after")],
      { concurrency: "unbounded" },
    );
    const bound = [...before, ...after];
    expect(new Set(removed.pairings.map((row) => row.pairing_id))).toEqual(
      new Set(["first", ...bound.flatMap(Option.toArray)]),
    );
    expect(yield* isRefused("late", key)).toBe(true);
    yield* bind("other again", second);

    yield* revokeGrants(sql, sam);
    expect(yield* isRefused("removed", second)).toBe(true);
    expect(yield* isRefused("removed")).toBe(true);
  }).pipe(Effect.provide(db)),
);

it.effect("lets someone in who was invited twice with the same email", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* recordShared(sql);
    const add = Effect.fnUntraced(function* (name: string, keys: ReadonlyArray<string> = []) {
      const id = MemberId.make(name);
      yield* sql`INSERT INTO shared_members(id,name) VALUES(${id},${name})`;
      yield* addGrant(sql, id, { ...input, keys });
      // Commons from before duplicates were refused have them in any order of ids.
      yield* sql`UPDATE shared_grants SET created_at=${name} WHERE member_id=${id}`;
      return id;
    });
    const older = yield* add("2026-01 older");
    const newer = yield* add("2026-02 newer");
    const [phone, laptop] = ["B", "C"].map((char) => "key:es384:" + char.repeat(64));
    let attempt = 0;
    const enroll = (additional: Partial<Parameters<typeof admit>[1]>) =>
      sql.withTransaction(admit(sql, { ...proof, nonce: `nonce ${++attempt}`, ...additional }));

    expect((yield* enroll({ identity, key: phone })).memberId).toBe(older);
    expect((yield* enroll({ identity, key: laptop })).memberId).toBe(older);
    // An active one wins over one that is only older.
    yield* sql`UPDATE shared_grants SET state='pending' WHERE member_id=${older}`;
    yield* sql`UPDATE shared_grants SET state='active' WHERE member_id=${newer}`;
    expect((yield* enroll({ identity })).memberId).toBe(newer);

    // Neither takes another account with that email, and a key two people list names neither.
    yield* sql`UPDATE shared_grants SET verified_email_issuer=${identity.iss},verified_email_sub='sam'`;
    expect(yield* Effect.isFailure(enroll({ identity: { ...identity, sub: "other" } }))).toBe(true);
    for (const name of ["kim", "lee"]) {
      const id = MemberId.make(name);
      yield* sql`INSERT INTO shared_members(id,name) VALUES(${id},${name})`;
      yield* addGrant(sql, id, { name, email: null, keys: [key] });
    }
    expect(yield* Effect.isFailure(enroll({ key }))).toBe(true);
    expect(yield* Effect.isFailure(enroll({ key, identity }))).toBe(true);
  }).pipe(Effect.provide(db)),
);
