import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";

import { describePlan } from "../cli/commonsSignIn.ts";
import * as ServerConfig from "../config.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { type ChangeOptions, runChange } from "./changeSignIn.ts";
import { makeFakeAuthorizer, Z3_ISSUER } from "./fakeAuthorizer.testkit.ts";
import { readMustChoose, readSignInSetting } from "./isCommons.ts";
import { clientSecretName } from "./signInRecords.ts";
import { startShared } from "./startShared.ts";
import { checkSignIn, type SignInOptions } from "./startSignIn.ts";

const origin = "https://commons.example.com";
const lasts = Duration.days(7);
const clientId = "commons";
const makeService = (name: string) =>
  makeFakeAuthorizer({
    issuer: `https://${name}.example.com`,
    clientId,
    clientSecret: `the secret of ${name}`,
    now: () => 0,
  });

/** A commons on disk that is started and changed from the command line. No server runs. */
const makeCommons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const services = [makeService("one"), makeService("two")] as const;
  const [one, two] = services;
  const z3 = makeFakeAuthorizer({ issuer: Z3_ISSUER, now: () => 0 });
  const started = { ...config, publicUrl: { origins: [origin], replacesRecorded: true } };
  const query = (sql: string) => {
    const db = new NodeSqlite.DatabaseSync(config.dbPath);
    try {
      return db.prepare(sql).all();
    } finally {
      db.close();
    }
  };
  const answer: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const service = [...services, z3].find(({ issuer }) => request.url.startsWith(issuer));
    // The library checks where an answer came from, which a made-up one does not know.
    return Object.defineProperty(await service!.fetch(request), "url", { value: request.url });
  };
  const variables: Record<string, string> = { T3CODE_BETA_PASS_ISSUER: Z3_ISSUER };
  const withSettings = <A, E, R>(run: Effect.Effect<A, E, R>) =>
    Effect.suspend(() =>
      Effect.provide(run, ConfigProvider.layer(ConfigProvider.fromUnknown({ ...variables }))),
    );
  /** What `t3 serve --commons` does before the server starts. */
  const start = (options: SignInOptions) =>
    Effect.gen(function* () {
      const signIn = yield* checkSignIn(started, options);
      yield* startShared(started, { ...options, signIn });
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, answer), withSettings);
  const change = (options: ChangeOptions) =>
    runChange(config, options).pipe(
      Effect.provideService(FetchHttpClient.Fetch, answer),
      withSettings,
    );
  const secretFileOf = Effect.fnUntraced(function* ({ issuer }: { readonly issuer: string }) {
    const path = `${config.baseDir}/${new URL(issuer).hostname}`;
    yield* fs.writeFileString(path, `the secret of ${new URL(issuer).hostname.split(".")[0]}\n`);
    return path;
  });
  /** The options that ask for one of the services. */
  const at = Effect.fnUntraced(function* (service: typeof one) {
    const secretFile = yield* secretFileOf(service);
    return { to: service.issuer, client: clientId, lasts, secretFile };
  });
  const secretOf = ({ issuer }: { readonly issuer: string }) =>
    fs
      .readFileString(`${config.secretsDir}/${clientSecretName({ issuer, clientId })}.bin`)
      .pipe(Effect.orElseSucceed(() => undefined));
  return { at, change, config, fs, one, query, secretOf, start, two, variables, z3 };
});
const provideCommons = Effect.provide(
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-change-sign-in-" }).pipe(
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  ),
);
const causeOf = (error: unknown) =>
  String(error instanceof Object && "cause" in error ? error.cause : error);

it.effect("the plan is checked first, and changes nothing by itself or while a server runs", () =>
  Effect.gen(function* () {
    const { at, change, config, one, query, start, two } = yield* makeCommons;
    expect(causeOf(yield* Effect.flip(change({})))).toContain("There is no commons");
    yield* start({ allow: ["Sam=email:sam@example.com", "Ana=email:ana@example.com"] });
    query("INSERT INTO shared_members (id, name) VALUES ('kim-1', 'Kim'), ('kim-2', 'Kim')");
    const tables = ["environment", "members", "grants", "sign_in", "replaced_emails"];
    const all = () => tables.map((table) => query(`SELECT * FROM shared_${table}`));
    const before = all();

    const asked = yield* at(one);
    const problemsOf = (emails: ReadonlyArray<string>, options: ChangeOptions = asked) =>
      change({ ...options, emails, isConfirmed: true }).pipe(
        Effect.map(({ plan, isDone }) => {
          expect(isDone).toBe(false);
          return plan.problems.join("\n");
        }),
      );
    const me = "owner=Me@Example.com";
    for (const [emails, says] of [
      [[], "The owner has no email"],
      [[me, "Kim=kim@example.com"], "Kim (kim-1), Kim (kim-2)"],
      [[me, "Lee=lee@example.com"], "Nobody here is called Lee"],
      [[me, "kim-1=Sam@example.com"], "Kim (kim-1) and Sam have the same email, sam@example.com"],
      [[me, "Sam=sam"], '"Sam=sam"'],
      [[me, "Sam=sa\u200Bm@example.com"], "--email takes"],
      [[me, "Sam=sam@\u212Ample.com"], "--email takes"],
      [[me, "Sam=a@example.com", "Sam=b@example.com"], "two addresses"],
    ] as const) {
      expect(yield* problemsOf(emails)).toContain(says);
    }
    expect(yield* problemsOf(["Sam=ana@example.com"], {})).toContain("have the same email");

    const refused = (options: ChangeOptions) => Effect.map(Effect.flip(change(options)), causeOf);
    expect(yield* refused({ to: "z3", withLinks: true })).toContain("already");
    expect(yield* refused({ ...asked, secretFile: undefined })).toContain("invalid_client");
    expect(yield* refused({ ...asked, client: "other" })).toContain("invalid_client");
    expect(yield* refused({ ...asked, lasts: undefined })).toContain("--lasts");
    expect(yield* refused({ ...asked, withLinks: true })).toContain("only one of");
    expect(yield* refused({ client: clientId, lasts })).toContain("--to");
    one.discovery = { issuer: two.issuer };
    expect(yield* refused(asked)).toContain("calls itself");
    one.discovery = {};
    one.isDown = true;
    expect(yield* refused(asked)).toContain("503");
    one.isDown = false;

    const emails = [me, "kim-1=kim@example.com"];
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* ServerOwnership.holdServerOwnershipLock(config.serverRuntimeStatePath);
        const { plan, isDone } = yield* change({ ...asked, emails });
        expect(isDone).toBe(false);
        expect(plan.people.map(({ id, email }) => [id, email]).slice(2, 4)).toEqual([
          ["kim-1", "kim@example.com"],
          ["kim-2", undefined],
        ]);
        const text = describePlan(plan, origin);
        for (const says of [
          "Kim (kim-1)",
          "kim@example.com (new)",
          "NO EMAIL",
          "nobody can sign in as: Kim (kim-2)",
          `${origin}/sign-in`,
          "Remove --sign-in",
        ]) {
          expect(text).toContain(says);
        }
        expect(yield* refused({ ...asked, emails, isConfirmed: true })).toContain("is running");
      }),
    );
    expect(all()).toEqual(before);

    const { plan, isDone } = yield* change({ ...asked, emails, isConfirmed: true });
    expect(isDone).toBe(true);
    expect(plan.problems).toEqual([]);
    expect(query("SELECT member_id, state, require_email FROM shared_grants ORDER BY 3")).toEqual(
      expect.arrayContaining([
        { member_id: "owner", state: "active", require_email: "me@example.com" },
        { member_id: "kim-1", state: "active", require_email: "kim@example.com" },
        { member_id: "kim-2", state: "active", require_email: null },
      ]),
    );
  }).pipe(Effect.scoped, provideCommons),
);

it.effect("one corrected email: what its person still needs, and whose names fool nobody", () =>
  Effect.gen(function* () {
    const { change, query, start } = yield* makeCommons;
    const key = `key:es384:${"B".repeat(64)}`;
    yield* start({ allow: [`Sam=email:sam@example.com;${key}`] });
    // As an older server left it, with "Require a confirmed email" on.
    query("ALTER TABLE shared_environment ADD COLUMN email_issuer TEXT");
    query("UPDATE shared_environment SET email_issuer = 'https://auth.example.com'");
    query(`INSERT INTO shared_members (id, name) VALUES ('m1', 'owner'),
      ('m2', 'Eve' || char(10) || '  Sam  sam@example.com' || char(27) || '[8m')`);
    const planOf = (email: string) =>
      Effect.map(change({ emails: [email] }), ({ plan }) => describePlan(plan, origin));

    const ofSam = yield* planOf("Sam=new@example.com");
    expect(ofSam).toContain("also need their key to sign in: Sam.");
    expect(ofSam).toMatch(/until they sign in with the email above: .*Sam/u);
    expect(ofSam).not.toContain("T3 Connect");
    expect(ofSam).not.toContain("\u001B");
    expect(ofSam.match(/^ +Sam /gmu)).toHaveLength(1);

    // The id, and not whoever is called that.
    const ofOwner = yield* planOf("owner=me@example.com");
    expect(ofOwner).toMatch(/^ +Owner +me@example.com \(new\)/mu);
    expect(ofOwner).toContain("owner (m1)");
    expect(ofOwner).toContain("through T3 Connect");

    yield* change({ emails: ["Sam=new@example.com"], isConfirmed: true });
    expect(
      query("SELECT require_email, require_key FROM shared_grants WHERE require_key = 1"),
    ).toEqual([{ require_email: "new@example.com", require_key: 1 }]);
  }).pipe(Effect.scoped, provideCommons),
);

it.effect("options of an earlier start neither undo a change nor let anyone in", () =>
  Effect.gen(function* () {
    const { at, change, one, query, secretOf, start, two } = yield* makeCommons;
    const key = `key:es384:${"B".repeat(64)}`;
    const old = { owner: key, allow: ["Sam=email:sam@example.com"] };
    yield* start(old);
    const names = () => query("SELECT name FROM shared_members ORDER BY name").map((r) => r.name);
    const owners = () => query("SELECT * FROM shared_grants WHERE member_id = 'owner'");

    const emails = ["owner=me@example.com", "Sam=sam@new.example.com"];
    yield* change({ ...(yield* at(one)), emails, isConfirmed: true });
    const owner = owners();
    // Sam's address may be someone else's by now, under whatever name the list has it.
    const logged: Array<string> = [];
    yield* start({
      ...old,
      allow: [...old.allow, "Max=email:sam@example.com"],
      signInLasts: Duration.days(1),
    }).pipe(
      Effect.provide(
        Logger.layer([Logger.make(({ message }) => void logged.push(String(message)))]),
      ),
    );
    expect(logged.filter((line) => line.includes("t3 commons-sign-in replaced"))).toHaveLength(1);
    expect(logged.filter((line) => line.includes("--sign-in-lasts was ignored"))).toHaveLength(1);
    expect(logged.join()).not.toContain("@example.com");
    expect(names()).toEqual(["Owner", "Sam"]);
    expect(owners()).toEqual(owner);
    const onlyKey = { ...old, allow: [`Sam=${key}`] };
    expect(causeOf(yield* Effect.flip(start(onlyKey)))).toContain("needs an email address");

    const atOne = { signIn: one.issuer, signInClient: clientId, signInLasts: lasts };
    yield* change({ ...(yield* at(two)), isConfirmed: true });
    expect(causeOf(yield* Effect.flip(start({ ...old, ...atOne })))).toContain(
      "t3 commons-sign-in",
    );
    yield* start({ ...old, signInSecret: Redacted.make("the secret of one") });
    expect(yield* secretOf(two)).toBe("the secret of two");
    expect(yield* secretOf(one)).toBeUndefined();

    yield* change({ to: "z3", withLinks: true, isConfirmed: true });
    expect(yield* secretOf(two)).toBeUndefined();
    expect(causeOf(yield* Effect.flip(start({ ...old, ...atOne })))).toContain(
      "t3 commons-sign-in",
    );
    yield* start({ ...old, signInSecret: Redacted.make("the secret of two") });
    expect(yield* secretOf(two)).toBeUndefined();
    expect(names()).toEqual(["Owner", "Sam"]);
    // A key they had to have is asked for as well, and lets nobody in by itself.
    expect(owners()).toMatchObject([
      { require_email: "me@example.com", require_key: 1, state: "pending" },
    ]);
  }).pipe(Effect.scoped, provideCommons),
);

it.effect("one service works fully wherever a change is cut off", () =>
  Effect.gen(function* () {
    const { at, change, config, fs, one, query, secretOf, start, two } = yield* makeCommons;
    yield* start({});
    yield* change({ ...(yield* at(one)), emails: ["owner=me@example.com"], isConfirmed: true });
    const asked = { ...(yield* at(two)), isConfirmed: true };

    const crash = Effect.fail(
      PlatformError.systemError({ _tag: "Unknown", module: "FileSystem", method: "any" }),
    );
    /** Nothing reaches the disk of the secrets any more after so many steps. */
    const crashingAfter = (steps: number): FileSystem.FileSystem => {
      let left = steps;
      const step = <A, R>(path: string, run: Effect.Effect<A, PlatformError.PlatformError, R>) =>
        Effect.suspend(() =>
          path.startsWith(`${config.secretsDir}/commons-sign-in`) && left-- <= 0 ? crash : run,
        );
      return {
        ...fs,
        writeFile: (path, data, options) => step(path, fs.writeFile(path, data, options)),
        chmod: (path, mode) => step(path, fs.chmod(path, mode)),
        rename: (from, to) => step(from, fs.rename(from, to)),
        remove: (path, options) => step(path, fs.remove(path, options)),
      };
    };
    const ends: Array<string> = [];
    for (let steps = 0; ; steps += 1) {
      const isDone = yield* change(asked).pipe(
        Effect.provideService(FileSystem.FileSystem, crashingAfter(steps)),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      const now = readSignInSetting(config.dbPath)?.issuer === two.issuer ? two : one;
      expect(yield* secretOf(now)).toBe(now === two ? "the secret of two" : "the secret of one");
      ends.push(now === two ? "new" : "old");
      if (isDone) break;
      if (now === two) yield* change({ ...(yield* at(one)), isConfirmed: true });
    }
    expect(new Set(ends)).toEqual(new Set(["old", "new"]));
    expect(ends.length).toBeGreaterThan(4);
    expect(yield* secretOf(one)).toBeUndefined();

    // Between the new secret and the change to the database.
    const stopped: FileSystem.FileSystem = {
      ...fs,
      rename: (from, to) =>
        fs
          .rename(from, to)
          .pipe(
            Effect.tap(() =>
              Effect.sync(() =>
                query(
                  `CREATE TRIGGER stop BEFORE INSERT ON shared_sign_in BEGIN SELECT RAISE(ABORT, 'stop'); END`,
                ),
              ),
            ),
          ),
    };
    yield* change({ ...(yield* at(one)), isConfirmed: true }).pipe(
      Effect.provideService(FileSystem.FileSystem, stopped),
      Effect.flip,
    );
    expect(readSignInSetting(config.dbPath)?.issuer).toBe(two.issuer);
    expect(yield* secretOf(two)).toBe("the secret of two");
    query("DROP TRIGGER stop");
    yield* change({ ...(yield* at(one)), isConfirmed: true });
    expect(yield* secretOf(one)).toBe("the secret of one");
    expect(yield* secretOf(two)).toBeUndefined();
  }).pipe(Effect.scoped, provideCommons),
);

it.effect("closing and opening a commons at the service it has", () =>
  Effect.gen(function* () {
    const { change, config, query, start, z3 } = yield* makeCommons;
    yield* start({ allow: ["Sam=email:sam@example.com"] });
    query(`INSERT INTO shared_members (id, name) VALUES ('kim-1', 'Kim')`);
    const refused = <A, E, R>(run: Effect.Effect<A, E, R>) => Effect.map(Effect.flip(run), causeOf);
    const emails = ["owner=me@example.com"];
    const inform = (options: ChangeOptions) =>
      Effect.map(change(options), ({ plan, warning }) => describePlan(plan, origin, warning));

    expect(yield* refused(change({ lasts: "token" }))).toContain("five minutes");
    z3.isDown = true;
    expect(yield* refused(change({ lasts, emails }))).toContain("503");
    z3.isDown = false;
    const closing = yield* inform({ lasts, emails });
    for (const says of [
      "at Z3's service. Links and keys let people in too.",
      "at Z3's service. That is the only way in. Each device signs in again after 7d.",
      "This closes the commons",
      "nobody can sign in as: Kim",
    ]) {
      expect(closing).toContain(says);
    }
    expect((yield* change({ lasts, emails, isConfirmed: true })).isDone).toBe(true);
    const closed = { issuer: Z3_ISSUER, clientId: undefined, lasts };
    expect(readSignInSetting(config.dbPath)).toEqual(closed);

    // A start changes the length, and neither the mode nor the service.
    yield* start({ signInLasts: Duration.days(1) });
    expect(readSignInSetting(config.dbPath)).toEqual({ ...closed, lasts: Duration.days(1) });
    for (const options of [
      { signInWithLinks: true },
      { signIn: "https://one.example.com", signInClient: clientId },
      { signInLasts: "token" },
    ] as const) {
      const says = "signInLasts" in options ? "five minutes" : "t3 commons-sign-in";
      expect(yield* refused(start(options))).toContain(says);
    }

    // It opens without the service, which may be why its owner wants that.
    z3.isDown = true;
    const opening = yield* inform({ withLinks: true });
    for (const says of [
      "This opens the commons",
      "give each a new link in People: Kim",
      "For now nobody can sign in with an email",
    ]) {
      expect(opening).toContain(says);
    }
    yield* change({ withLinks: true, isConfirmed: true });
    expect(readSignInSetting(config.dbPath)).toEqual({ ...closed, lasts: undefined });
    yield* start({ signIn: "z3", signInWithLinks: true });
    expect(yield* refused(start({ signInLasts: lasts }))).toContain("t3 commons-sign-in");
  }).pipe(Effect.scoped, provideCommons),
);

it.effect("a setting that named another email service asks the owner to choose", () =>
  Effect.gen(function* () {
    const { change, config, query, start, variables } = yield* makeCommons;
    yield* start({ allow: ["Sam=email:sam@example.com"] });
    variables.T3CODE_EMAIL_ATTESTER_URL = "https://mail.example.com";
    yield* start({});
    expect(describePlan((yield* change({})).plan, origin)).toContain("Nobody signs in");
    const refusal = yield* Effect.flip(change({ withLinks: true }));
    expect(causeOf(refusal)).toContain("Say who checks the emails");

    query("UPDATE shared_environment SET must_choose_sign_in = 1");
    yield* change({ to: "z3", withLinks: true, isConfirmed: true });
    expect(readMustChoose(config.dbPath)).toBe(false);
    expect(describePlan((yield* change({})).plan, origin)).toContain("at Z3's service");
  }).pipe(Effect.scoped, provideCommons),
);
