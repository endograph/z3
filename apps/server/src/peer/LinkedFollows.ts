import type { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpThreadReadResult,
  type OrchestratorMcpFailure,
  type OrchestratorMcpThreadTimelineItem,
} from "@t3tools/contracts/orchestratorMcp";
import { ThreadFollowError, type ThreadFollowSetInput } from "@t3tools/contracts/threadFollows";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { UPDATE_LIMIT } from "../orchestration-v2/followedUpdates.ts";
import * as ThreadFollows from "../orchestration-v2/ThreadFollows.ts";
import { isTerminalRunStatus } from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import { refusesBeforePosition } from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

const TICK = "5 seconds";
const READ_INTERVAL_MS = 30_000;
const LONGEST_BACKOFF_MS = 5 * 60_000;
const SHARED_CHECK_MS = 60 * 60_000;
const CONCURRENT_READS = 4;
/** A thread that ran far ahead while this machine slept is caught up over several reads. */
const PAGES_PER_READ = 5;
const PAGE_ITEMS = 100;
const RECENT_RUNS = 50;

type Follow = ThreadFollows.LinkedFollow["follow"];

const keyOf = (follow: Follow) =>
  `${follow.threadId} ${follow.sourceEnvironmentId} ${follow.sourceThreadId}`;

/**
 * Follows of threads in linked environments. It asks for each thread's messages over the link this
 * environment already holds, as an agent here would, so the source needs nothing new and gains no
 * way back. A stream would carry the whole thread all day; a read past the last message is small.
 */
export class LinkedFollows extends Context.Service<
  LinkedFollows,
  {
    /** What a client or an agent asks for, for sources here and in linked environments alike. */
    readonly set: (input: ThreadFollowSetInput) => Effect.Effect<void, ThreadFollowError>;
    readonly start: Effect.Effect<void, never, Scope.Scope>;
    /** Reads every follow that is due. */
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/peer/LinkedFollows") {}

const make = Effect.gen(function* () {
  const follows = yield* ThreadFollows.ThreadFollows;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const reads = new Map<string, { readonly dueAt: number; readonly failures: number }>();
  const personalUntil = new Map<EnvironmentId, number>();

  const call = <S extends Schema.Decoder<unknown>>(
    environmentId: EnvironmentId,
    tool: string,
    args: Record<string, unknown>,
    success: S,
  ) =>
    peers.call({
      environmentId,
      tool,
      arguments: args,
      limits: { runtimeMode: "approval-required", interactionMode: "default" },
      success,
    });

  const readThread = (
    follow: Pick<Follow, "sourceEnvironmentId" | "sourceThreadId">,
    page: { readonly afterPosition?: number; readonly beforePosition?: number },
  ) =>
    call(
      follow.sourceEnvironmentId,
      "t3_thread_read",
      {
        threadId: follow.sourceThreadId,
        view: "messages",
        limit: PAGE_ITEMS,
        runLimit: RECENT_RUNS,
        maxCharsPerItem: UPDATE_LIMIT,
        ...page,
      },
      OrchestratorMcpThreadReadResult,
    );
  // An older peer pages a cursorless read forward and refuses the cursor that would ask otherwise.
  const readNewest = (follow: Follow) =>
    readThread(follow, { beforePosition: Number.MAX_SAFE_INTEGER }).pipe(
      Effect.catchIf(refusesBeforePosition, () => readThread(follow, {})),
    );

  /** Whether others work there. An environment without the tool cannot be shared. */
  const isShared = Effect.fn("LinkedFollows.isShared")(function* (environmentId: EnvironmentId) {
    const now = yield* Clock.currentTimeMillis;
    if ((personalUntil.get(environmentId) ?? 0) > now) return false;
    const { shared } = yield* call(
      environmentId,
      "t3_sharing_read",
      {},
      Schema.Struct({ shared: Schema.Boolean }),
    ).pipe(
      Effect.catchIf(
        ({ code, message }) => code === "invalid_request" && message.includes("not found"),
        () => Effect.succeed({ shared: false }),
      ),
    );
    if (!shared) personalUntil.set(environmentId, now + SHARED_CHECK_MS);
    return shared;
  });

  const readFollow = Effect.fn("LinkedFollows.read")(function* ({
    follow,
    othersWrite,
    ...known
  }: ThreadFollows.LinkedFollow) {
    const { sourceEnvironmentId } = follow;
    if (!othersWrite && (yield* isShared(sourceEnvironmentId))) {
      return yield* follows.recordShared(sourceEnvironmentId);
    }
    let { cursor, cursorItem, seenAt } = known;
    // Set when the last message read is gone there, by a rewind: only what changed since is new.
    let changedAfter: string | null = null;
    const messages: ThreadFollows.LinkedMessage[] = [];
    let page: OrchestratorMcpThreadReadResult;
    let openRun: RunId | null | undefined;
    let pages = 0;
    do {
      const isCursor = (item: OrchestratorMcpThreadTimelineItem | undefined) =>
        item?.position === cursor && item.itemId === cursorItem;
      // The page starts with the last message read, to see that the thread still has it.
      const isAhead = known.started || cursor >= 0;
      page = yield* isAhead
        ? readThread(follow, { afterPosition: Math.max(cursor - 1, -1) })
        : readNewest(follow);
      const hasCursor = isCursor(page.items[0]);
      if (isAhead && cursor >= 0 && !hasCursor) {
        changedAfter = seenAt;
        page = yield* readNewest(follow);
      }
      const { person } = page.thread;
      if (person !== undefined && !othersWrite) {
        return yield* follows.recordShared(sourceEnvironmentId);
      }
      for (const item of hasCursor ? page.items.slice(1) : page.items) {
        if (isOrchestrationV2WorkActive(item.status)) {
          openRun = item.runId;
          break;
        }
        cursor = item.position;
        cursorItem = item.itemId;
        const isNew = changedAfter === null || item.updatedAt > changedAfter;
        if (item.updatedAt > seenAt) seenAt = item.updatedAt;
        const role =
          item.type === "assistant_message"
            ? "assistant"
            : item.type === "user_message" && item.createdBy === "user"
              ? "user"
              : null;
        const text = item.text?.trim() ?? "";
        if (!isNew || role === null || text === "" || item.visibility !== "local") continue;
        messages.push({
          role,
          person: person ?? null,
          text,
          clipped: item.textTruncated,
          createdAt: item.updatedAt,
          runId: item.runId,
          wakes: known.started && item.startedByFollow !== true,
        });
      }
      pages += 1;
    } while (page.hasMore && openRun === undefined && pages < PAGES_PER_READ);

    const isWhole = !page.hasMore || openRun !== undefined;
    const link = yield* links.get(sourceEnvironmentId).pipe(Effect.orElseSucceed(Option.none));
    yield* follows.recordRead(follow, {
      title: page.thread.title,
      environment: Option.match(link, { onNone: () => "", onSome: ({ label }) => label }),
      busy: page.thread.activeRunId !== null && page.thread.pendingRequestCount === 0,
      // While its only message is still being written, there is no place to go on from.
      started: known.started || (isWhole && (cursor >= 0 || openRun === undefined)),
      cursor,
      cursorItem,
      seenAt,
      messages,
      ended: (runId) => {
        if (!isWhole || runId === openRun) return undefined;
        const run = page.recentRuns.find((recent) => recent.runId === runId);
        // Older than the runs a read lists, or gone with a rewind.
        if (run === undefined) return page.recentRuns.length < RECENT_RUNS ? "dropped" : "replied";
        if (!isTerminalRunStatus(run.status)) return undefined;
        return ["completed", "failed", "interrupted"].includes(run.status) ? "replied" : "dropped";
      },
    });
  });

  const isUnlinked = (environmentId: EnvironmentId) =>
    links.disabled !== undefined
      ? Effect.succeed(true)
      : links.get(environmentId).pipe(
          Effect.map(Option.isNone),
          Effect.orElseSucceed(() => false),
        );

  const problemOf = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    { code }: OrchestratorMcpFailure,
  ) {
    if (code === "thread_not_found") return "deleted";
    if (code === "capability_denied") return "unlinked";
    return (yield* isUnlinked(environmentId)) ? "unlinked" : "unreachable";
  });

  const readDue = Effect.fnUntraced(function* (linked: ThreadFollows.LinkedFollow) {
    const { follow } = linked;
    const key = keyOf(follow);
    const failures = yield* readFollow(linked).pipe(
      Effect.as(0),
      Effect.catch((error) =>
        problemOf(follow.sourceEnvironmentId, error).pipe(
          Effect.flatMap((problem) => follows.recordProblem(follow, problem)),
          Effect.as((reads.get(key)?.failures ?? 0) + 1),
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("A followed thread could not be read.", { cause }).pipe(
              Effect.as((reads.get(key)?.failures ?? 0) + 1),
            ),
      ),
    );
    reads.set(key, {
      failures,
      dueAt:
        (yield* Clock.currentTimeMillis) +
        Math.min(LONGEST_BACKOFF_MS, READ_INTERVAL_MS * 2 ** Math.min(failures, 10)),
    });
  });

  const sweep = Effect.gen(function* () {
    const linked = yield* follows.linked;
    const now = yield* Clock.currentTimeMillis;
    const keys = new Set(linked.map(({ follow }) => keyOf(follow)));
    for (const key of reads.keys()) if (!keys.has(key)) reads.delete(key);
    // A link that ended here stops its news now, not when the next read is due.
    const ended = new Set<EnvironmentId>();
    for (const id of new Set(linked.map(({ follow }) => follow.sourceEnvironmentId))) {
      if (yield* isUnlinked(id)) ended.add(id);
    }
    yield* Effect.forEach(
      linked.filter(({ follow }) => ended.has(follow.sourceEnvironmentId)),
      ({ follow }) => follows.recordProblem(follow, "unlinked"),
      { discard: true },
    );
    yield* Effect.forEach(
      linked.filter(({ follow }) => (reads.get(keyOf(follow))?.dueAt ?? 0) <= now),
      readDue,
      { concurrency: CONCURRENT_READS, discard: true },
    );
  }).pipe(Effect.withSpan("LinkedFollows.sweep"));

  const followLinked = Effect.fnUntraced(function* (
    follow: Follow,
    options: { readonly act: boolean | undefined; readonly accepted: boolean },
  ) {
    const refused = Effect.mapError(
      ({ message }: { readonly message: string }) => new ThreadFollowError({ detail: message }),
    );
    const link = yield* links.get(follow.sourceEnvironmentId).pipe(refused);
    if (Option.isNone(link)) {
      return yield* new ThreadFollowError({
        detail: links.disabled ?? "This environment is not linked to that one.",
      });
    }
    const othersWrite = yield* isShared(follow.sourceEnvironmentId).pipe(refused);
    const { thread } = yield* readThread(follow, {}).pipe(refused);
    yield* follows.followLinked(follow, {
      ...options,
      othersWrite,
      title: thread.title,
      environment: link.value.label,
    });
  });

  return LinkedFollows.of({
    set: Effect.fn("LinkedFollows.set")(function* ({ following, act, accept, ...named }) {
      const { threadId, sourceThreadId, sourceEnvironmentId } = named;
      if (
        sourceEnvironmentId === undefined ||
        sourceEnvironmentId === (yield* environment.getEnvironmentId)
      ) {
        const follow = { threadId, sourceThreadId };
        return yield* following ? follows.follow(follow, { act }) : follows.unfollow(follow);
      }
      const follow = { threadId, sourceThreadId, sourceEnvironmentId };
      if (!following) return yield* follows.unfollow(follow);
      const change = { act, accepted: accept === true };
      const key = keyOf(follow);
      reads.set(key, {
        failures: 0,
        dueAt: (yield* Clock.currentTimeMillis) + READ_INTERVAL_MS,
      });
      if (!(yield* follows.updateLinked(follow, change))) yield* followLinked(follow, change);
      // What comes after this counts as new, so where the source stands now is read right away.
      const linked = (yield* follows.linked).find((known) => keyOf(known.follow) === key);
      if (linked !== undefined && !linked.started) yield* readDue(linked);
    }),
    sweep,
    start: forkParked(
      sweep.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Followed threads elsewhere could not be read.", { cause }),
        ),
        Effect.repeat(Schedule.spaced(TICK)),
      ),
    ),
  });
});

export const layer = Layer.effect(LinkedFollows, make);
