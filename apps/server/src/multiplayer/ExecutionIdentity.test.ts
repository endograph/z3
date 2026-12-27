import * as NodeServices from "@effect/platform-node/NodeServices";
import { runAs } from "@t3tools/shared/executionIdentity";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import * as ExecutionIdentity from "./ExecutionIdentity.ts";

it("a person's command gets none of the server's logins", () => {
  const { env, args } = ExecutionIdentity.memberCommand("alice", "claude", ["--version"], {
    PATH: "/home/server/bin:/opt/tools/bin:relative",
    HOME: "/home/server",
    CLAUDE_CONFIG_DIR: "/home/server/.claude",
    CLAUDE_CODE_OAUTH_TOKEN: "server-token",
    ANTHROPIC_API_KEY: "server-token",
    GH_TOKEN: "server-token",
    T3CODE_HOME: "/home/server/.t3",
    SSH_AUTH_SOCK: "/run/user/1000/agent",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    CLAUDE_CODE_ENTRYPOINT: "sdk",
    TERM: "xterm",
  });
  expect(Object.keys(env).toSorted()).toEqual([
    "CLAUDE_CODE_ENTRYPOINT",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_KEY_0",
    "GIT_CONFIG_VALUE_0",
    "PATH",
    "T3_MEMBER_PATH",
    "TERM",
  ]);
  expect(env.T3_MEMBER_PATH?.split(":")[0]).toBe("/opt/tools/bin");
  expect(env.T3_MEMBER_PATH).not.toContain("/home/server");
  expect(args.join(" ")).not.toContain("server-token");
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
    const none = ExecutionIdentity.memberEnvironment(process.env);
    expect(Object.values(none).join("\n")).not.toContain("ambient");
    expect(none).toMatchObject({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory" });

    const given = {
      T3_MCP_BEARER_TOKEN: "this-thread",
      T3_ACP_MCP_AUTHORIZATION: "Bearer this-thread",
      T3CODE_THREAD_ID: "thread",
      MCP_CONNECTION_NONBLOCKING: "1",
    };
    const passed = ExecutionIdentity.memberEnvironment({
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
      GIT_CONFIG_KEY_1: "safe.directory",
    });
    expect(passed.CLAUDE_CODE_CUSTOM_HEADERS).toBeUndefined();
    expect(Object.values(passed).join("\n")).not.toContain("ambient");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("a CLI in the server's home is looked up in the person's own", () => {
  const { args } = ExecutionIdentity.memberCommand("alice", "/home/server/bin/claude", [], {});
  expect(args.at(-1)).toBe("claude");
});

it.effect.each([
  { osUser: null, case: "without an account" },
  { osUser: "no-such-account-here", case: "whose account is gone" },
])("a person $case starts nothing, not even as the server", ({ osUser }) => {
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
    const launch = yield* ExecutionIdentity.bindLaunch(
      (command: string, args: ReadonlyArray<string>, _options: { stdio: ReadonlyArray<unknown> }) =>
        started.push(ChildProcess.make(command, args)),
    );
    const error = yield* Effect.flip(spawner.spawn(ChildProcess.make("true", [])));
    expect(error.reason._tag).toBe("PermissionDenied");
    expect(() => launch("true", [], { stdio: [] })).toThrow();
    expect(started).toEqual([]);
  }).pipe(
    runAs({ memberId: "alice", label: "Alice", osUser, isOwner: false }),
    Effect.scoped,
    Effect.provide(
      ExecutionIdentity.layerSpawner.pipe(
        Layer.provide(layerBase),
        Layer.provide(NodeServices.layer),
      ),
    ),
  );
});
