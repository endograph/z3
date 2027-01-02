import { CommandId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MemberId } from "@t3tools/contracts/multiplayer";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import { orchestrationV2WorktreePending } from "@t3tools/shared/orchestrationV2ThreadError";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { isPeerGitProjectId } from "@t3tools/contracts/peerLink";
import { ThreadFollowError } from "@t3tools/contracts/threadFollows";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerConfig from "../config.ts";
import * as CommandPolicy from "../orchestration-v2/CommandPolicy.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadFollows from "../orchestration-v2/ThreadFollows.ts";
import { prependToTurns } from "../orchestration-v2/turnContext.ts";
import { hubDirectory } from "../peer/gitBridge/hubPath.ts";
import * as AgentLaunch from "../process/agentLaunch.ts";
import { CurrentPerson, type Person, runAs } from "./CurrentPerson.ts";
import { makeLoadComments } from "./appComments.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";

type Command = OrchestrationV2ServerCommand;
type ThreadCreate = Extract<Command, { readonly type: "thread.create" }>;
type Dispatch = Orchestrator.OrchestratorV2Shape["dispatch"];

/** The thread a command acts on; null for commands that act on none a person owns. */
const targetOf = (command: Command): ThreadId | null =>
  "threadId" in command
    ? command.threadId
    : "parentThreadId" in command
      ? command.parentThreadId
      : "targetThreadId" in command
        ? command.targetThreadId
        : null;

/** Gives a person a thread of their own beside someone else's. */
export class SharedThreadJoins extends Context.Service<
  SharedThreadJoins,
  {
    readonly join: (
      threadId: ThreadId,
      memberId: MemberId,
      as: Pick<ThreadCreate, "createdBy" | "creationSource" | "linkOrigin">,
    ) => Effect.Effect<ThreadId, ThreadFollowError>;
  }
>()("t3/multiplayer/SharedThreads/SharedThreadJoins") {}

/**
 * An agent finds its own sessions in its account folder, so a fork of someone else's thread starts
 * from what the thread says instead.
 */
export const layerPolicy = Layer.effect(
  CommandPolicy.CommandPolicyV2,
  Effect.gen(function* () {
    const base = yield* CommandPolicy.CommandPolicyV2;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    if (!store.isShared()) return base;
    return CommandPolicy.CommandPolicyV2.of({
      ...base,
      decideForkExecution: Effect.fn("SharedThreads.decideForkExecution")(function* (input) {
        const fork = yield* projections
          .findThread(input.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        const source = fork?.lineage.parentThreadId ?? null;
        const isOwn =
          source !== null &&
          (yield* store.memberThread(source)).memberId ===
            (yield* store.memberThread(input.threadId)).memberId;
        return yield* base.decideForkExecution({
          ...input,
          sameProvider: input.sameProvider && isOwn,
        });
      }),
    });
  }),
);

/**
 * Keeps people out of each other's threads. Commands reach this from clients, agents and T3
 * itself; only the last carry no identity, and they act on threads that already have an owner.
 */
export const layerOrchestrator = Layer.effectContext(
  Effect.gen(function* () {
    const base = yield* Orchestrator.OrchestratorV2;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const follows = yield* ThreadFollows.ThreadFollows;
    const random = yield* SecureRandom.SecureRandom;
    const joining = yield* KeyedLock.make<string>();

    const refuse = (detail: string) => new ThreadFollowError({ detail });

    /** The person's thread that follows this one from the same checkout, and is followed by it. */
    const joinedThread = Effect.fnUntraced(function* (
      source: OrchestrationV2AppThread,
      memberId: MemberId,
    ) {
      const all = yield* follows.all;
      const followed = new Set(
        all.flatMap((follow) => (follow.threadId === source.id ? [follow.sourceThreadId] : [])),
      );
      for (const { threadId, sourceThreadId } of all) {
        if (sourceThreadId !== source.id || !followed.has(threadId)) continue;
        if ((yield* store.memberThread(threadId)).memberId !== memberId) continue;
        const own = yield* projections.findThread(threadId);
        if (
          own !== null &&
          own.deletedAt === null &&
          own.projectId === source.projectId &&
          own.worktreePath === source.worktreePath
        ) {
          return own.id;
        }
      }
      return undefined;
    });

    const join: SharedThreadJoins["Service"]["join"] = Effect.fn("SharedThreads.join")(
      function* (threadId, memberId, as) {
        if ((yield* store.memberThread(threadId)).memberId === memberId) return threadId;
        const source = yield* projections.getThread(threadId);
        if (source.deletedAt !== null) return yield* refuse("This thread was deleted.");
        const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
        if (orchestrationV2WorktreePending(source.worktreePath, runs)) {
          return yield* refuse(
            "This thread's worktree is still being set up. Try again when it is ready.",
          );
        }
        const joined = yield* joinedThread(source, memberId);
        if (joined !== undefined) return joined;
        const own = ThreadId.make(yield* random.uuidV4());
        // Claimed first, so no client sees the thread before it knows whose it is.
        yield* store.claimThread({ threadId: own, memberId });
        yield* base.dispatch({
          ...as,
          type: "thread.create",
          commandId: CommandId.make(`join:${own}`),
          threadId: own,
          projectId: source.projectId,
          title: source.title,
          titleRenamed: true,
          modelSelection: source.modelSelection,
          runtimeMode: source.runtimeMode,
          interactionMode: source.interactionMode,
          branch: source.branch,
          worktreePath: source.worktreePath,
        });
        // These only tell: both work in one checkout and would else wake each other all day.
        yield* follows.follow({ threadId: own, sourceThreadId: threadId });
        yield* follows.follow({ threadId, sourceThreadId: own });
        return own;
      },
      (effect, threadId, memberId) =>
        // A request that ends early must not leave a thread that follows nothing.
        joining
          .withLock(`${threadId}:${memberId}`, Effect.uninterruptible(effect))
          .pipe(
            Effect.mapError((error) =>
              error._tag === "ThreadFollowError" ? error : refuse(error.message),
            ),
          ),
    );

    const claimCreated = Effect.fnUntraced(function* (
      command: Command,
      caller: Person | undefined,
    ) {
      const created =
        command.type === "thread.fork"
          ? { threadId: command.targetThreadId, from: command.sourceThreadId }
          : command.type === "thread.create"
            ? {
                threadId: command.threadId,
                from: command.linkOrigin === undefined ? command.launchedFrom?.threadId : undefined,
              }
            : undefined;
      if (created === undefined) return;
      const { threadId, from } = created;
      // Naming a thread that is there already makes nothing, so it cannot make it one's own.
      const existing = yield* projections
        .findThread(threadId)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (existing !== null) return;
      // Without a caller or a launching thread it stays unclaimed, and unclaimed work is refused.
      const memberId =
        caller?.id ?? (from === undefined ? undefined : (yield* store.memberThread(from)).memberId);
      if (memberId !== undefined) yield* store.claimThread({ threadId, memberId });
    });

    const dispatch: Dispatch = Effect.fn("SharedThreads.dispatch")(function* (command) {
      if (!store.isShared()) return yield* base.dispatch(command);
      const caller = yield* CurrentPerson;
      yield* claimCreated(command, caller);
      const target = targetOf(command);
      if (target === null) return yield* base.dispatch(command);
      const { memberId } = yield* store.memberThread(target);
      // A captain reads and steers the threads it runs, on its own owner's account.
      if (
        command.type === "thread.captain.assign" &&
        command.captainThreadId !== null &&
        (yield* store.memberThread(command.captainThreadId)).memberId !== memberId
      ) {
        return yield* new Orchestrator.OrchestratorCommandRejectedError({
          commandId: command.commandId,
          commandType: command.type,
          cause: new Error("A captain can only run threads of the person it belongs to."),
        });
      }
      // Whoever asks, the work and the coding agent it reaches are the thread owner's.
      const asOwner = runAs(store.personOf(memberId));
      if (
        caller === undefined ||
        memberId === caller.id ||
        command.type === "thread.create" ||
        command.type === "thread.fork"
      ) {
        return yield* base.dispatch(command).pipe(asOwner);
      }
      switch (command.type) {
        // One run, named by its id. Their thread, their queue and their agent's process stay theirs.
        case "run.interrupt":
          return yield* base
            .dispatch({ ...command, reason: `${caller.name} stopped this.` })
            .pipe(asOwner);
        // Reading someone's thread must not mark it read for them.
        case "thread.visit":
        case "thread.mark-unread":
          return { sequence: 0, storedEvents: [] };
        // An outside app's, which starts nothing.
        case "thread.comment.post":
          return yield* base.dispatch(command).pipe(asOwner);
        default:
          return yield* new Orchestrator.OrchestratorCommandRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            cause: new Error(
              `This thread belongs to ${store.personOf(memberId)?.name}. Join it to work there in a thread of your own.`,
            ),
          });
      }
    });

    return Context.make(
      Orchestrator.OrchestratorV2,
      Orchestrator.OrchestratorV2.of({ ...base, dispatch }),
    ).pipe(Context.add(SharedThreadJoins, { join }));
  }),
);

/** Background work of a thread runs as whoever the thread belongs to. */
export const layerExecutor = Layer.effect(
  EffectWorker.OrchestrationEffectExecutorV2,
  Effect.gen(function* () {
    const base = yield* EffectWorker.OrchestrationEffectExecutorV2;
    const store = yield* MultiplayerStore.MultiplayerStore;
    return EffectWorker.OrchestrationEffectExecutorV2.of({
      execute: Effect.fn("SharedThreads.execute")(function* (effect, options) {
        return yield* base
          .execute(effect, options)
          .pipe(runAs(yield* store.personOfThread(effect.threadId)));
      }),
    });
  }),
);

const formatInstructions = (instructions: string) =>
  [
    "<environment_instructions>",
    instructions === ""
      ? "The owner of this commons withdrew its environment instructions. Earlier ones no longer apply."
      : "The owner of this commons, an environment several people share, gives every agent here these standing instructions. They replace earlier ones and are not part of the user's request.",
    ...(instructions === ""
      ? []
      : ["", instructions.replaceAll("environment_instructions", "environment instructions")]),
    "</environment_instructions>",
  ].join("\n");

/** For agents in a project that reached this commons over Z3's git bridge: its origin names a forge. */
export const HUB_INSTRUCTIONS = [
  "<git_bridge>",
  "This project came to this commons through Z3's git bridge. Its `origin` is Z3's hub on this machine, not GitHub or another forge, even though its URL names one. To hand work over, commit it and push its branch with `git push origin <branch>`. Only what is pushed there can be received by a thread on someone's personal machine, which reviews it and publishes it to the forge. Work sent from a personal machine arrives with `git pull`.",
  "</git_bridge>",
].join("\n");

/** Opens provider sessions as the thread's owner and tells their agent what the environment's owner asks. */
export const layerSessions = Layer.effect(
  ProviderSessionManager.ProviderSessionManagerV2,
  Effect.gen(function* () {
    const base = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const { baseDir, stateDir } = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const isInBridgedProject = Effect.fn("SharedThreads.isInBridgedProject")(
      function* (projectId: ProjectId) {
        return (
          isPeerGitProjectId(projectId) &&
          (yield* fileSystem.exists(hubDirectory(path, stateDir, projectId)))
        );
      },
      Effect.orElseSucceed(() => false),
    );
    const loadComments = yield* makeLoadComments;
    const withComments = prependToTurns(() => loadComments);

    const withInstructions = prependToTurns(() => {
      // What each thread's agent was told, and how often it had compacted its context by then.
      const told = new Map<ThreadId, { readonly instructions: string; readonly at: number }>();
      return Effect.fnUntraced(function* ({ threadId, appThread }) {
        const instructions = store.instructions();
        const at = yield* store.compactions(threadId);
        const before = told.get(threadId);
        const isNew = before === undefined || before.at !== at;
        const texts: string[] = [];
        if (isNew ? instructions !== "" : before.instructions !== instructions)
          texts.push(formatInstructions(instructions));
        if (isNew && (yield* isInBridgedProject(appThread.projectId))) texts.push(HUB_INSTRUCTIONS);
        const sent = Effect.sync(() => void told.set(threadId, { instructions, at }));
        if (texts.length === 0) {
          yield* sent;
          return null;
        }
        return { text: texts.join("\n\n"), sent };
      });
    });

    return ProviderSessionManager.ProviderSessionManagerV2.of({
      ...base,
      open: Effect.fn("SharedThreads.openSession")(function* (input) {
        const refuse = (reason: string) =>
          new ProviderSessionManager.ProviderSessionOpenError({
            instanceId: input.modelSelection.instanceId,
            providerSessionId: input.providerSessionId,
            // The thread shows this error's text, unlike a plain one's.
            cause: new ProviderSetupError({
              instanceId: input.modelSelection.instanceId,
              operation: "open",
              detail: reason,
            }),
          });
        const person = yield* store.personOfThread(input.threadId);
        if (person !== undefined && !(yield* store.isActive(person.id))) {
          return yield* refuse(
            store.member(person.id) === undefined
              ? "Nobody here owns this work, so it cannot run."
              : `${person.name} no longer has access to this environment.`,
          );
        }
        const problem = yield* AgentLaunch.findProblem(baseDir).pipe(
          Effect.provideService(Path.Path, path),
        );
        if (problem !== undefined) return yield* refuse(problem);
        if (person === undefined) return yield* base.open(input);
        return withComments(withInstructions(yield* base.open(input).pipe(runAs(person))));
      }),
    });
  }),
);
