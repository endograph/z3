import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  encodeThreadAvatarTag,
  listThreadAvatarTags,
  type ThreadAvatar,
} from "@t3tools/contracts/threadAvatarTag";
import { planBotTagChanges } from "@t3tools/contracts/botThreads";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { lucideAvatarSvg } from "@t3tools/shared/lucideAvatar";
import { dispatchFailure, newCommandId } from "../../threadAccess.ts";
import * as ServerConfig from "../../../config.ts";
import {
  saveThreadAvatarFromFile,
  saveThreadAvatarSvg,
} from "../../../assets/ThreadAvatarStore.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import type * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import type { ThreadToolkit } from "./tools.ts";
import type * as Tool from "effect/ai/Tool";

type Thread = OrchestrationV2ThreadProjection["thread"];
type Threads = Pick<ThreadManagement.ThreadManagementService["Service"], "dispatch">;
type Avatar = NonNullable<Tool.Parameters<typeof ThreadToolkit.tools.t3_thread_organize>["avatar"]>;

const avatarTag = Effect.fn("mcp.avatarTag")(function* (thread: Thread, requestedAvatar: Avatar) {
  // A lucide icon is stored as an SVG asset, so clients without lucide (mobile) show it.
  // An unknown name keeps the plain lucide tag.
  const lucideSvg =
    requestedAvatar.kind === "lucide"
      ? lucideAvatarSvg(requestedAvatar.name, requestedAvatar.color)
      : null;
  const rawAvatar = lucideSvg === null ? requestedAvatar : { kind: "svg" as const, svg: lucideSvg };
  let resolvedAvatar: ThreadAvatar;
  if (rawAvatar.kind === "svg" || rawAvatar.kind === "file") {
    const configOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    if (Option.isNone(configOpt)) {
      return yield* new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "Server storage is unavailable for image avatars.",
      });
    }
    const stateDir = configOpt.value.stateDir;
    let baseDir: string | null = thread.worktreePath ?? null;
    if (rawAvatar.kind === "file" && baseDir === null) {
      const projectsOpt = yield* Effect.serviceOption(ProjectService.ProjectService);
      if (Option.isSome(projectsOpt)) {
        const projectOpt = yield* projectsOpt.value
          .getById(thread.projectId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isSome(projectOpt)) {
          baseDir = projectOpt.value.workspaceRoot;
        }
      }
    }
    const assetId = yield* Effect.try({
      try: () =>
        rawAvatar.kind === "svg"
          ? saveThreadAvatarSvg(stateDir, rawAvatar.svg)
          : saveThreadAvatarFromFile(stateDir, rawAvatar.path, baseDir),
      catch: (cause) =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: cause instanceof Error ? cause.message : "Invalid avatar image.",
        }),
    });
    resolvedAvatar = { kind: "asset", assetId };
  } else {
    resolvedAvatar = rawAvatar;
  }
  const nextTag = encodeThreadAvatarTag(resolvedAvatar);
  if (nextTag === null) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Invalid thread avatar.",
    });
  }

  return nextTag;
});

export const setThreadAvatar = Effect.fn("mcp.setThreadAvatar")(function* (
  threads: Threads,
  thread: Thread,
  avatar: Avatar | null,
) {
  const nextTag = avatar === null ? null : yield* avatarTag(thread, avatar);
  const existingTags = thread.tags ?? [];
  let sequence = 0;
  for (const tag of listThreadAvatarTags(existingTags)) {
    if (tag === nextTag) continue;
    const removed = yield* threads
      .dispatch({
        commandId: yield* newCommandId(),
        threadId: thread.id,
        type: "thread.tag.set",
        tag,
        tagged: false,
      })
      .pipe(Effect.mapError(dispatchFailure));
    sequence = removed.sequence;
  }
  if (nextTag !== null && !existingTags.includes(nextTag)) {
    const added = yield* threads
      .dispatch({
        commandId: yield* newCommandId(),
        threadId: thread.id,
        type: "thread.tag.set",
        tag: nextTag,
        tagged: true,
      })
      .pipe(Effect.mapError(dispatchFailure));
    sequence = added.sequence;
  }
  return { sequence };
});

export const setThreadBot = Effect.fn("mcp.setThreadBot")(function* (
  threads: Threads,
  thread: Thread,
  action: "mark_bot" | "unmark_bot",
) {
  const isBot = action === "mark_bot";
  let sequence = 0;
  for (const change of planBotTagChanges(thread.tags, isBot)) {
    const result = yield* threads
      .dispatch({
        commandId: yield* newCommandId(),
        threadId: thread.id,
        type: "thread.tag.set",
        tag: change.tag,
        tagged: change.tagged,
      })
      .pipe(Effect.mapError(dispatchFailure));
    sequence = result.sequence;
  }
  if (isBot && thread.autoSettleDisabledAt == null) {
    const autoSettleResult = yield* threads
      .dispatch({
        commandId: yield* newCommandId(),
        threadId: thread.id,
        type: "thread.auto-settle.set",
        enabled: false,
      })
      .pipe(Effect.mapError(dispatchFailure));
    sequence = autoSettleResult.sequence;
  }
  return { sequence };
});
