import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { MemberId } from "@t3tools/contracts/multiplayer";
import { parseMemberGrant } from "@t3tools/shared/memberIdentity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import { recordShared } from "./MultiplayerStore.ts";
import {
  addGrant,
  admit,
  authorizeDeviceLink,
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
    const results = yield* Effect.forEach(
      ["a", "b"],
      (nonce) => Effect.option(enroll({ key, identity, nonce, token: "secret" })),
      { concurrency: 2 },
    );
    expect(results.map((r) => r._tag).sort()).toEqual(["None", "Some"]);
    expect(yield* Effect.flip(authorizeDeviceLink(sql, id))).toMatchObject({
      _tag: "AdmissionDenied",
    });
    expect(yield* Effect.flip(enroll({ key }))).toMatchObject({ required: "email" });
    expect(
      yield* Effect.flip(enroll({ key, identity: { ...identity, sub: "other" } })),
    ).toMatchObject({ _tag: "AdmissionDenied" });
    expect((yield* enroll({ key, identity })).memberId).toBe(id);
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
    expect(yield* enrollmentLink(sql, id, false)).toEqual({ token: "z3m_email" });
    yield* sql.withTransaction(revokeKey(sql, id, key));
    expect(yield* Effect.isFailure(sql.withTransaction(revokeKey(sql, id, second)))).toBe(true);
    const next = (key: string) =>
      sql.withTransaction(admit(sql, { ...proof, nonce: "another", key, identity }));
    expect(yield* Effect.isFailure(next(key))).toBe(true);
    expect((yield* next(second)).memberId).toBe(id);
  }).pipe(Effect.provide(db)),
);
