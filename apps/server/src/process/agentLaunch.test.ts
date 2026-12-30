import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { MemberId } from "@t3tools/contracts/multiplayer";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";

import * as ServerConfig from "../config.ts";
import { runAs } from "../multiplayer/CurrentPerson.ts";
import * as AgentLaunch from "./agentLaunch.ts";

const layerTest = AgentLaunch.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-agent-launch-" })),
  Layer.provideMerge(NodeServices.layer),
);
const bob = { id: MemberId.make("bob"), name: 'Bob "$HOME" O\'Neil' };
const FOLDERS = "${CLAUDE_CONFIG_DIR##*/accounts/} ${CODEX_HOME##*/accounts/}";
const SCRIPT = `echo "$L|$T3_PERSON|$T3_PERSON_NAME|$1|$2|${FOLDERS}"; exit 3`;
const BOBS_FOLDERS = "bob/claudeAgent bob/codex";

const setUp = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = (yield* Path.Path).join((yield* ServerConfig.ServerConfig).baseDir, "launcher");
  const scope = yield* AgentScope;
  const start = (name = "claude", shared = false) =>
    Effect.gen(function* () {
      const env = {
        ...process.env,
        T3_PERSON: undefined,
        T3_PERSON_NAME: undefined,
        CLAUDE_CONFIG_DIR: undefined,
        CODEX_HOME: undefined,
        T3CODE_THREAD_ID: name === "claude" ? "thread" : undefined,
      };
      const args = ["-c", SCRIPT, "agent", "two words", '$HOME "'];
      const launch = yield* scope.wrap({ command: "sh", args, name, env, shared });
      const child = yield* ChildProcess.make(launch.command, launch.args, { env });
      const [stdout, stderr, code] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(child.stdout)),
          Stream.mkString(Stream.decodeText(child.stderr)),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout: stdout.trim(), stderr, code: Number(code), command: launch.command };
    }).pipe(Effect.scoped);
  const install = Effect.fnUntraced(function* (mode: number, interpreter = "/bin/sh") {
    yield* fs.writeFileString(path, `#!${interpreter}\nexport L=launched\nexec "$@"\n`);
    yield* fs.chmod(path, mode);
  });
  return { fs, path, start, install };
});

it.effect("starts work through the launcher, for a person, with its arguments untouched", () =>
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) === "win32") return;
    const { install, start } = yield* setUp;
    const rest = 'two words|$HOME "';
    expect(yield* start()).toMatchObject({ stdout: `|||${rest}|`, code: 3, command: "sh" });
    expect((yield* start().pipe(runAs(bob))).stdout).toBe(
      `|bob|${bob.name}|${rest}|${BOBS_FOLDERS}`,
    );

    yield* install(0o755);
    expect((yield* start()).stdout).toBe(`launched|||${rest}|`);
    expect(yield* start().pipe(runAs(bob))).toMatchObject({
      stdout: `launched|bob|${bob.name}|${rest}|${BOBS_FOLDERS}`,
      code: 3,
    });
    // It names no thread, and still starts for the person whose copy of the provider it is.
    expect((yield* start("cursor-sdk").pipe(runAs(bob))).stdout).toBe(
      `launched|bob|${bob.name}|${rest}|${BOBS_FOLDERS}`,
    );
    expect((yield* start("acp", true).pipe(runAs(bob))).stdout).toBe(
      `launched|bob|${bob.name}|${rest}|${BOBS_FOLDERS}`,
    );
    // T3 Code's own checks do not go through it.
    expect((yield* start("acp").pipe(runAs(bob))).stdout).toBe(`|||${rest}|`);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("never starts work without a launcher that is there and cannot run", () =>
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) === "win32") return;
    const { fs, install, path, start } = yield* setUp;
    const refuses = Effect.gen(function* () {
      for (const attempt of [start(), start().pipe(runAs(bob)), start("opencode")]) {
        expect(yield* attempt).toMatchObject({
          stdout: "",
          stderr: expect.stringContaining(`The launcher ${path} cannot run.`),
          code: 126,
        });
      }
      yield* fs.remove(path, { recursive: true });
    });
    yield* install(0o644);
    yield* refuses;
    yield* install(0o755, "/nonexistent/sh");
    yield* refuses;
    yield* fs.makeDirectory(path);
    yield* refuses;
    yield* fs.symlink("/nonexistent/launcher", path);
    yield* refuses;
    expect((yield* start()).code).toBe(3);
  }).pipe(Effect.provide(layerTest)),
);
