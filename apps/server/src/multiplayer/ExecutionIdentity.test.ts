import * as NodeServices from "@effect/platform-node/NodeServices";
import { runAs } from "@t3tools/shared/executionIdentity";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import * as ExecutionIdentity from "./ExecutionIdentity.ts";
import { accountHomeProblem } from "./HostCheck.ts";

const alice = { memberId: "alice", home: "/data/people/alice" };

it("a person's command gets their folder and none of the server's logins", () => {
  const env = ExecutionIdentity.personEnvironment(
    alice,
    {
      PATH: "/opt/tools/bin",
      HOME: "/home/server",
      CLAUDE_CONFIG_DIR: "/home/server/.claude",
      CLAUDE_CODE_OAUTH_TOKEN: "server-token",
      ANTHROPIC_API_KEY: "server-token",
      GH_TOKEN: "server-token",
      T3CODE_HOME: "/home/server/.t3",
      T3_PERSON: "bob",
      SSH_AUTH_SOCK: "/run/user/1000/agent",
      XDG_CONFIG_HOME: "/home/server/.config",
      XDG_RUNTIME_DIR: "/run/user/1000",
      CLAUDE_CODE_ENTRYPOINT: "sdk",
      TERM: "xterm",
    },
    "thread",
  );
  expect(env).toEqual({
    CLAUDE_CODE_ENTRYPOINT: "sdk",
    DBUS_SESSION_BUS_ADDRESS: "disabled:",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "user.useConfigOnly",
    GIT_CONFIG_VALUE_0: "true",
    GNUPGHOME: "/data/people/alice/./.gnupg",
    HOME: "/data/people/alice",
    PATH: "/data/people/alice/.local/bin:/data/people/alice/bin:/data/people/alice/.npm-global/bin:/data/people/alice/.bun/bin:/opt/tools/bin",
    SCREENDIR: "/data/people/alice/.run",
    T3CODE_THREAD_ID: "thread",
    T3_PERSON: "alice",
    TERM: "xterm",
    TMUX_TMPDIR: "/data/people/alice/.run",
    XDG_RUNTIME_DIR: "/data/people/alice/.run",
  });
});

it("what the server was started with stays with it, and what a command is given arrives", () => {
  const ambient = {
    MCP_TOKEN: "ambient",
    MCP_CONNECTION_NONBLOCKING: "ambient",
    T3CODE_CUSTOM: "ambient",
    T3_MCP_BEARER_TOKEN: "ambient",
    T3_ACP_MCP_AUTHORIZATION: "Bearer ambient",
    CLAUDE_CODE_CUSTOM_HEADERS: "ambient",
    HTTPS_PROXY: "http://owner:ambient@proxy.example",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "http.https://git.example/.extraheader",
    GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic ambient",
    GIT_CONFIG_KEY_1: "credential.helper",
    GIT_CONFIG_VALUE_1: "ambient",
  };
  for (const [name, value] of Object.entries(ambient)) vi.stubEnv(name, value);
  try {
    const none = ExecutionIdentity.personEnvironment(alice, process.env);
    expect(Object.values(none).join("\n")).not.toContain("ambient");
    expect(none).toMatchObject({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.useConfigOnly" });

    const given = {
      T3_MCP_BEARER_TOKEN: "this-thread",
      T3_ACP_MCP_AUTHORIZATION: "Bearer this-thread",
      T3CODE_THREAD_ID: "thread",
      MCP_CONNECTION_NONBLOCKING: "1",
    };
    const passed = ExecutionIdentity.personEnvironment(alice, {
      ...process.env,
      ...given,
      CLAUDE_CODE_CUSTOM_HEADERS: "from settings",
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_2: "http.https://github.example/.extraheader",
      GIT_CONFIG_VALUE_2: "AUTHORIZATION: basic their-own",
    });
    expect(passed).toMatchObject({
      ...given,
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "http.https://github.example/.extraheader",
      GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic their-own",
      GIT_CONFIG_KEY_1: "user.useConfigOnly",
    });
    expect(passed.CLAUDE_CODE_CUSTOM_HEADERS).toBeUndefined();
    expect(Object.values(passed).join("\n")).not.toContain("ambient");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("work whose person is unknown starts nothing, not even as the server", () => {
  const started: Array<ChildProcess.Command> = [];
  const layerBase = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.map(ChildProcessSpawner.ChildProcessSpawner, (base) =>
      ChildProcessSpawner.make((command) => {
        started.push(command);
        return base.spawn(command);
      }),
    ),
  );
  return Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const later = yield* ExecutionIdentity.boundSpawner(spawner);
    const command = ChildProcess.make("true", []);
    expect((yield* Effect.flip(spawner.spawn(command))).reason._tag).toBe("PermissionDenied");
    const outside = later.spawn(command).pipe(runAs(undefined));
    expect((yield* Effect.flip(outside)).reason._tag).toBe("PermissionDenied");
    expect(started).toEqual([]);
  }).pipe(
    runAs({ memberId: "nobody", label: "This work", home: null, isOwner: false }),
    Effect.scoped,
    Effect.provide(
      ExecutionIdentity.layerSpawner.pipe(
        Layer.provide(layerBase),
        Layer.provide(NodeServices.layer),
      ),
    ),
    Effect.runPromise,
  );
});

it.effect("sharing is refused while the Linux account's home holds or could get logins", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const problem = () => accountHomeProblem(home, `${home}/.t3`);
    for (const folder of [".t3", ".ssh", "projects"]) yield* fs.makeDirectory(`${home}/${folder}`);
    yield* fs.writeFileString(`${home}/.ssh/config`, "");
    yield* fs.writeFileString(`${home}/.profile`, "");
    expect(problem()).toContain(`chown root: ${home} && `);
    yield* fs.chmod(`${home}/.ssh`, 0o555);
    yield* fs.chmod(home, 0o555);
    expect(problem()).toBeNull();
    yield* fs.chmod(home, 0o755);
    yield* fs.makeDirectory(`${home}/.codex`);
    yield* fs.chmod(`${home}/.ssh`, 0o755);
    yield* fs.writeFileString(`${home}/.ssh/id_ed25519`, "");
    yield* fs.chmod(home, 0o555);
    expect(problem()).toContain(`${home}/.codex, ${home}/.ssh/id_ed25519`);
    yield* fs.chmod(home, 0o755);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
