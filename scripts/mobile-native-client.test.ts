import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

// oxlint-disable effecttsgo/node-builtin-import -- Exercise the actual Git index and macOS kernel lock.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { syncBuilder, tryLock, expoProject } from "../z3/scripts/ios-builder.ts";
import {
  NativeClientError,
  nativeBuildMode,
  resolveArtifact,
  withIosBuilder,
} from "./mobile-native-client.ts";

const fingerprint = "b".repeat(40);
// No PATH and no shared cache: a build or Blacksmith dispatch that slips through fails fast.
const isolatedHome = (environment: Record<string, string> = {}, marker = false) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "native-client-home-" });
    if (marker) {
      yield* fs.makeDirectory(path.join(home, ".config/t3-task-cache"), { recursive: true });
      yield* fs.writeFileString(path.join(home, ".config/t3-task-cache/remote-only"), "");
    }
    const env = { HOME: home, PATH: "", T3_NATIVE_CLIENT_CACHE: "off", ...environment };
    return { fs, path, home, env };
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer))(
  "remote-only builds",
  (it) => {
    it.effect("the marker wins over T3_NATIVE_CLIENT_BUILD=local", () =>
      Effect.gen(function* () {
        const mode = (environment: Record<string, string>, marker: boolean) =>
          isolatedHome(environment, marker).pipe(
            Effect.flatMap(({ home, env }) =>
              nativeBuildMode(home).pipe(Effect.provideService(HostProcess.Environment, env)),
            ),
            Effect.map((result) => result.mode),
          );
        assert.strictEqual(yield* mode({ T3_NATIVE_CLIENT_BUILD: "local" }, true), "remote");
        assert.strictEqual(yield* mode({ T3_NATIVE_CLIENT_BUILD: "remote" }, false), "remote");
        assert.strictEqual(yield* mode({ T3_NATIVE_CLIENT_BUILD: "local" }, false), "local");
        assert.strictEqual(yield* mode({}, false), "default");
      }),
    );

    it.effect("keeps local builds off if the marker cannot be checked", () =>
      Effect.gen(function* () {
        const { home, env, fs, path } = yield* isolatedHome({ T3_NATIVE_CLIENT_BUILD: "local" });
        yield* fs.writeFileString(path.join(home, ".config"), "not a directory");
        const result = yield* nativeBuildMode(home).pipe(
          Effect.provideService(HostProcess.Environment, env),
        );
        assert.strictEqual(result.mode, "remote");
      }),
    );

    it.effect("fails with next steps instead of building after a miss", () =>
      Effect.gen(function* () {
        const { env, home } = yield* isolatedHome({ T3_NATIVE_CLIENT_BUILD: "local" }, true);
        const error = yield* resolveArtifact(home, "android", "arm64-v8a", fingerprint).pipe(
          Effect.provideService(HostProcess.Environment, env),
          Effect.flip,
        );
        assert.instanceOf(error, NativeClientError);
        assert.include(error.message, "never builds one (~/.config/t3-task-cache/remote-only");
        assert.include(error.message, "bash infra/task-cache/install.sh");
        assert.include(error.message, "vp run mobile:install android --prepare --abi arm64-v8a");
      }),
    );

    it.effect("still uses a client that is already cached here", () =>
      Effect.gen(function* () {
        const { fs, path, env, home } = yield* isolatedHome({ T3_NATIVE_CLIENT_BUILD: "remote" });
        const directory = path.join(
          home,
          ".cache/t3code/native-clients/artifacts/android/development-x86_64",
          fingerprint,
        );
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.writeFileString(path.join(directory, "app-debug.apk"), "apk");
        const artifact = yield* resolveArtifact(home, "android", "x86_64", fingerprint).pipe(
          Effect.provideService(HostProcess.Environment, env),
        );
        assert.strictEqual(artifact.source, "local");
      }),
    );
  },
);

const sandbox = () => NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "ios-builder-"));

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "mirrors dirty, added and deleted files without touching the source index or rewriting unchanged files",
  () => {
    using temp = sandbox();
    const repo = NodePath.join(temp.path, "caller");
    NodeFS.mkdirSync(repo);
    const git = (...args: string[]) =>
      NodeChildProcess.execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    const write = (file: string, data: string) =>
      NodeFS.writeFileSync(NodePath.join(repo, file), data);
    git("init", "-q");
    write(".gitignore", "ignored\n");
    write("dirty", "old");
    write("same", "keep");
    write("deleted", "old");
    git("add", ".");
    git(
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "base",
    );
    const builder = syncBuilder(repo, temp.path);
    const unchanged = NodePath.join(builder, "same");
    NodeFS.utimesSync(unchanged, 100, 100);
    write("dirty", "staged");
    git("add", "dirty");
    write("dirty", "unstaged");
    write("new file", "untracked");
    write("ignored", "local");
    NodeFS.unlinkSync(NodePath.join(repo, "deleted"));
    const head = git("symbolic-ref", "HEAD");
    const index = NodePath.join(repo, ".git/index");
    const before = NodeFS.readFileSync(index);
    syncBuilder(repo, temp.path);
    assert.deepEqual(NodeFS.readFileSync(index), before);
    assert.equal(git("symbolic-ref", "HEAD"), head);
    assert.equal(git("show", ":dirty"), "staged");
    assert.equal(NodeFS.readFileSync(NodePath.join(repo, "dirty"), "utf8"), "unstaged");
    assert.equal(NodeFS.readFileSync(NodePath.join(builder, "dirty"), "utf8"), "unstaged");
    assert.equal(NodeFS.readFileSync(NodePath.join(builder, "new file"), "utf8"), "untracked");
    assert.isFalse(NodeFS.existsSync(NodePath.join(builder, "deleted")));
    assert.isFalse(NodeFS.existsSync(NodePath.join(builder, "ignored")));
    assert.equal(NodeFS.statSync(unchanged).mtimeMs, 100000);
    const swift = "apps/mobile/modules/example/ios/Example.swift";
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(repo, swift)), { recursive: true });
    write(swift, "first");
    syncBuilder(repo, temp.path);
    for (const file of [
      "T3CodeDev.xcworkspace/contents.xcworkspacedata",
      "Pods/Manifest.lock",
      "Pods/Pods.xcodeproj/project.pbxproj",
    ]) {
      const output = NodePath.join(builder, "apps/mobile/ios", file);
      NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
      NodeFS.writeFileSync(output, "");
    }
    expoProject(builder, "config")?.();
    write(swift, "edit");
    syncBuilder(repo, temp.path);
    assert.isUndefined(expoProject(builder, "config"));
    write(swift + "Extra.swift", "new");
    syncBuilder(repo, temp.path);
    assert.isFunction(expoProject(builder, "config"));
  },
);

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "takes over a crashed iOS build and keeps fallback under the same lock",
  () =>
    Effect.gen(function* () {
      using temp = sandbox();
      const child = NodeChildProcess.spawnSync(process.execPath, [
        "--input-type=module",
        "-e",
        `import { tryLock } from '${new URL("../z3/scripts/ios-builder.ts", import.meta.url).href}';
     if (tryLock(process.argv[1], "first").release) process.exit(7)`,
        temp.path,
      ]);
      assert.equal(child.status, 7);
      const check = Effect.sync(() => {
        assert.include(tryLock(temp.path, "other").holder ?? "", "second (PID");
      });
      const result = yield* withIosBuilder(
        temp.path,
        "second",
        Effect.succeed(false),
        Effect.fail("fingerprint mismatch"),
        check,
      );
      assert.equal(result, "build");
      const unexpected = Effect.die("already built");
      assert.equal(
        yield* withIosBuilder(temp.path, "third", Effect.succeed(true), unexpected, unexpected),
        "local",
      );
    }),
);
