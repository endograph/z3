import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export class BridgeError extends Schema.TaggedError<BridgeError>()("BridgeError", {
  message: Schema.String,
  code: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}

const isBridgeError = Schema.is(BridgeError);
export const bridgeFailure = (message: string, code?: string) => (cause: unknown) =>
  isBridgeError(cause) ? cause : new BridgeError({ message, ...(code ? { code } : {}), cause });

export const bridgeCommand = (cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv) =>
  ChildProcess.make(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "submodule.recurse=false",
      "-c",
      "maintenance.auto=false",
      "-c",
      "gc.auto=0",
      "-c",
      "filter.lfs.smudge=",
      "-c",
      "filter.lfs.process=",
      "-c",
      "filter.lfs.required=false",
      ...args,
    ],
    {
      cwd,
      forceKillAfter: "2 seconds",
      extendEnv: false,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        LC_ALL: "C",
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_LFS_SKIP_SMUDGE: "1",
        ...env,
      },
    },
  );

export const makeGit = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const git = Effect.fn("GitBridge.git")(
    function* (
      cwd: string,
      args: readonly string[],
      options?: {
        env?: NodeJS.ProcessEnv;
        stdin?: string;
        allowMissing?: boolean;
        maxBytes?: number;
        truncate?: boolean;
        onTruncated?: () => void;
        timeout?: Duration.Input;
      },
    ) {
      const child = yield* spawner.spawn(bridgeCommand(cwd, args, options?.env));
      const [code, out, err] = yield* Effect.all(
        [
          child.exitCode,
          collectUint8StreamText({
            stream: child.stdout,
            maxBytes: options?.maxBytes ?? 16 * 1024 * 1024,
          }),
          collectUint8StreamText({ stream: child.stderr, maxBytes: 8192 }),
          Stream.run(
            options?.stdin ? Stream.make(Buffer.from(options.stdin)) : Stream.empty,
            child.stdin,
          ),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.timeout(options?.timeout ?? "30 minutes"));
      if (code !== 0) {
        if (options?.allowMissing && code === 1) return "";
        if (args.includes("push") && /non-fast-forward|fetch first|\[rejected\]/i.test(err.text)) {
          return yield* new BridgeError({
            message:
              "The commons branch has diverged. Receive its commits first or send to a different targetBranch.",
          });
        }
        return yield* new BridgeError({
          message: args.includes("push")
            ? "Git push failed. A partial pack cannot resume. Retry the send, using a direct or Tailscale route for large seeds."
            : args.includes("fetch")
              ? "Git fetch failed. The connection closed or Git rejected the incoming objects."
              : "Git could not complete this bridge operation.",
        });
      }
      if (out.truncated) {
        if (!options?.truncate)
          return yield* new BridgeError({
            message: "Git bridge output exceeded its safety limit.",
          });
        options.onTruncated?.();
      }
      return out.text.replace(/\n$/, "");
    },
    Effect.scoped,
    Effect.mapError(bridgeFailure("Could not run Git.")),
  );
  return git;
});
export type Git = Effect.Success<typeof makeGit>;

export const checkBranch = Effect.fn("GitBridge.checkBranch")(function* (
  git: Git,
  cwd: string,
  branch: string,
) {
  if (
    branch.startsWith("-") ||
    branch.includes("@{") ||
    branch.includes("\0") ||
    (yield* git(cwd, ["check-ref-format", "--branch", branch]).pipe(Effect.option)).pipe(
      Option.getOrNull,
    ) !== branch
  )
    return yield* new BridgeError({ message: "Choose a valid literal Git branch name." });
  return branch;
});
