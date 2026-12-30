import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as PeerGitBridge from "../../../peer/gitBridge/PeerGitBridge.ts";
import { BridgeError } from "../../../peer/gitBridge/bridgeGit.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertNotLinked, callerLinkOrigin } from "../../linkOrigin.ts";
import type { Caller } from "../../threadAccess.ts";
import { GitBridgeToolkit } from "./tools.ts";

const checkCaller = Effect.fn("GitBridgeToolkit.checkCaller")(function* (caller: Caller) {
  yield* assertNotLinked(caller, "use this environment's links");
  if (caller.scope.linkedEnvironments === false || callerLinkOrigin(caller) !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Git bridge requires a local caller with linked environments enabled.",
    });
  }
});

const checkAccess = Effect.fn("GitBridgeToolkit.checkAccess")(function* <R>(
  check: Effect.Effect<Caller, OrchestratorMcpFailure, R>,
) {
  const access = check.pipe(Effect.tap(checkCaller));
  const { caller } = yield* access;
  const context = yield* Effect.context<R>();
  return {
    // The thread as it is now: an agent can have moved to another worktree since its run began.
    caller:
      caller === undefined
        ? undefined
        : { projectId: caller.projectId, worktreePath: caller.worktreePath },
    recheck: access.pipe(
      Effect.provideContext(context),
      Effect.asVoid,
      Effect.mapError((cause) => new BridgeError({ message: cause.message, cause })),
    ),
  };
});
const failed = Effect.mapError(
  (error: BridgeError) =>
    new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
);

export const layer = McpToolAccess.toLayer(GitBridgeToolkit, {
  t3_git_bridge_send: McpToolAccess.writesEnvironment((input, check) =>
    Effect.gen(function* () {
      const bridge = yield* PeerGitBridge.PeerGitBridge;
      const { caller, recheck } = yield* checkAccess(check);
      return yield* bridge.send(input, recheck, caller).pipe(failed);
    }),
  ),
  t3_git_bridge_receive: McpToolAccess.writesEnvironment((input, check) =>
    Effect.gen(function* () {
      const bridge = yield* PeerGitBridge.PeerGitBridge;
      const { caller, recheck } = yield* checkAccess(check);
      return yield* bridge.receive(input, recheck, caller).pipe(failed);
    }),
  ),
});
