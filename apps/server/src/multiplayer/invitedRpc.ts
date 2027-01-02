import type { AssetResource } from "@t3tools/contracts/assets";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerAction } from "@t3tools/contracts/multiplayer";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2GetThreadProjectionError,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2SubscribeThreadInput,
  type OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts/orchestrationV2";
import { RpcScopeAuthorization, WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import type { ServerConfig as ServerConfigWire } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import type * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { issueAssetUrl } from "../assets/AssetAccess.ts";
import {
  parseThreadSegmentFromAttachmentId,
  threadHtmlRenderAttachmentIds,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { requiredScopesForRpcCall, rpcAuthorizationError } from "../auth/RpcAuthorization.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { readCaptainTerms, readThreadCaptainTerms } from "../orchestration-v2/captainTerms.ts";
import { captainItem } from "../orchestration-v2/captainView.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from "../orchestration-v2/ProjectionStore.ts";
import { shouldPublishShellApplicationEvent } from "../orchestration-v2/ShellStream.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { rpcInitialItems } from "../rpcInitialItems.ts";
import {
  invitedProject,
  invitedThreadShell,
  invitedTurnItem,
  makeInvitedStreamFilter,
} from "./invitedView.ts";
import * as Multiplayer from "./Multiplayer.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { invitedThreads } from "./threadInvites.ts";

type Rpcs = RpcGroup.Rpcs<typeof WsRpcGroup>;

/** All that someone invited to single threads may call. Whatever is not here is refused. */
export const INVITED_RPC_METHODS = [
  WS_METHODS.serverGetConfig,
  WS_METHODS.subscribeServerConfig,
  WS_METHODS.subscribeServerLifecycle,
  WS_METHODS.serverProbe,
  WS_METHODS.serverReportClientActivity,
  WS_METHODS.multiplayerSubscribe,
  WS_METHODS.multiplayerRun,
  WS_METHODS.assetsCreateUrl,
  ORCHESTRATION_V2_WS_METHODS.subscribeShell,
  ORCHESTRATION_V2_WS_METHODS.subscribeThread,
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  ORCHESTRATION_V2_WS_METHODS.getTurnItem,
] as const;
type InvitedRpc = Extract<Rpcs, { readonly _tag: (typeof INVITED_RPC_METHODS)[number] }>;

const isInvitedRpc = (rpc: Rpcs): rpc is InvitedRpc =>
  (INVITED_RPC_METHODS as ReadonlyArray<string>).includes(rpc._tag);
const rpcs = Array.from(WsRpcGroup.requests.values());
const InvitedRpcGroup = RpcGroup.make(...rpcs.filter(isInvitedRpc));

/**
 * A client's socket ends on a method its server does not know, so every other one is there too. The
 * middleware refuses them; these handlers only make sure that none can answer.
 */
const refusals = Object.fromEntries(
  rpcs
    .filter((rpc) => !isInvitedRpc(rpc))
    .map((rpc) => [rpc._tag, () => Effect.fail(rpcAuthorizationError(AuthOrchestrationReadScope))]),
);
const layerRefusals = RpcGroup.make(
  ...rpcs.filter((rpc): rpc is Exclude<Rpcs, InvitedRpc> => !isInvitedRpc(rpc)),
).toLayer(refusals as never) as Layer.Layer<Rpc.ToHandler<Exclude<Rpcs, InvitedRpc>>>;

/** What this person can open now, asked of the tables each time so that a removal counts at once. */
const makeReach = Effect.fn("InvitedRpc.makeReach")(function* (
  session: EnvironmentAuth.AuthenticatedSession,
) {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* MultiplayerStore.MultiplayerStore;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const id = MultiplayerStore.memberOfSession(session);
  const shared = invitedThreads(sql, id).pipe(Effect.orDie);
  const canRead = (threadId: ThreadId) =>
    Effect.map(shared, (threadIds) => threadIds.includes(threadId));

  const captainTerms = (threadId: ThreadId) => readThreadCaptainTerms(sql, threadId);

  /**
   * An item as one of their threads shows it, null for one that is gone, and undefined for one
   * they may not ask for. The rows a fork took over keep the ids of the thread they come from.
   */
  const readItem = Effect.fn("InvitedRpc.readItem")(function* (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) {
    for (const threadId of yield* shared) {
      const isHere = threadId === input.threadId;
      const found = isHere
        ? (yield* threads.getTurnItem(input)).item
        : ((yield* threads.getTimelinePage(threadId, {
            itemId: input.itemId,
            limit: 1,
          })).items.find((row) => row.sourceThreadId === input.threadId)?.item ?? null);
      if (found === null) {
        if (isHere) return null;
        continue;
      }
      const item = captainItem(yield* captainTerms(threadId), found);
      if (item !== null) return item;
    }
    return undefined;
  });
  const canReadItem = (input: { readonly threadId: ThreadId; readonly itemId: TurnItemId }) =>
    readItem(input).pipe(
      Effect.map((item) => item !== undefined),
      Effect.orElseSucceed(() => false),
    );

  /** A file of a message, or what a tool of the thread rendered. */
  const canReadAttachment = Effect.fn("InvitedRpc.canReadAttachment")(
    function* (attachmentId: string) {
      const segment = parseThreadSegmentFromAttachmentId(attachmentId);
      for (const threadId of yield* shared) {
        const terms = yield* captainTerms(threadId);
        const page = yield* threads.getTimelinePage(threadId, { attachmentId, limit: 1 });
        if (page.items.some((row) => captainItem(terms, row.item) !== null)) return true;
        if (segment === null || segment !== toSafeThreadAttachmentSegment(threadId)) continue;
        const rows = yield* sql<{ turn_item_id: TurnItemId }>`
        SELECT turn_item_id FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} AND type = 'dynamic_tool'
          AND instr(payload_json, ${attachmentId}) > 0`;
        for (const { turn_item_id: itemId } of rows) {
          const { item } = yield* threads.getTurnItem({ threadId, itemId });
          const shown = item === null ? null : captainItem(terms, item);
          if (shown?.type !== "dynamic_tool") continue;
          if (threadHtmlRenderAttachmentIds(threadId, [shown]).includes(attachmentId)) return true;
        }
      }
      return false;
    },
    Effect.orElseSucceed(() => false),
  );

  const canReadAsset = (resource: AssetResource) => {
    if (resource._tag === "tool-output-image") return canReadItem(resource);
    // The document of an app could call the tools behind it.
    if (resource._tag !== "attachment" || resource.renderIntent !== undefined) {
      return Effect.succeed(false);
    }
    return canReadAttachment(resource.attachmentId);
  };

  /** Completes once the thread is out of reach. Subscribed first, so no removal slips past. */
  const untilUnreadable = (threadId: ThreadId) =>
    Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* PubSub.subscribe(store.changes);
        const afterSequence = yield* threads.getThreadEventSequence(threadId);
        const readable = Effect.gen(function* () {
          while (yield* canRead(threadId)) {
            while ((yield* PubSub.take(changes)).type !== "access");
          }
        });
        const putAway = threads
          .streamStoredEventsFrom({ threadId, afterSequence, lifecycleOnly: true })
          .pipe(
            Stream.filter(
              ({ event }) => event.type === "thread.archived" || event.type === "thread.deleted",
            ),
            Stream.runHead,
          );
        yield* Effect.raceFirst(readable, putAway);
      }),
    ).pipe(Effect.ignore);

  return { id, shared, canRead, readItem, canReadItem, canReadAsset, untilUnreadable };
});

const canRun = (
  canRead: (threadId: ThreadId) => Effect.Effect<boolean>,
  action: MultiplayerAction,
) =>
  action.type === "thread.watch"
    ? canRead(action.threadId)
    : Effect.succeed(action.type === "link.begin" && action.access === "read-only");

/** Refuses by default. The scope of a session is not asked: it stands for these methods alone. */
const layerAuthorization = (session: EnvironmentAuth.AuthenticatedSession) =>
  Layer.effect(
    RpcScopeAuthorization,
    Effect.gen(function* () {
      const reach = yield* makeReach(session);
      const always = () => Effect.succeed(true);
      const checks: {
        readonly [Method in InvitedRpc["_tag"]]: (payload: never) => Effect.Effect<boolean>;
      } = {
        [WS_METHODS.serverGetConfig]: always,
        [WS_METHODS.subscribeServerConfig]: always,
        [WS_METHODS.subscribeServerLifecycle]: always,
        [WS_METHODS.serverProbe]: always,
        [WS_METHODS.serverReportClientActivity]: always,
        [WS_METHODS.multiplayerSubscribe]: always,
        [WS_METHODS.multiplayerRun]: (action: MultiplayerAction) => canRun(reach.canRead, action),
        [WS_METHODS.assetsCreateUrl]: (input: { readonly resource: AssetResource }) =>
          reach.canReadAsset(input.resource),
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: always,
        [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: { readonly threadId: ThreadId }) =>
          reach.canRead(input.threadId),
        [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: (input: {
          readonly threadId: ThreadId;
          readonly itemId: TurnItemId;
        }) =>
          Effect.flatMap(reach.canRead(input.threadId), (canRead) =>
            canRead ? reach.canReadItem(input) : Effect.succeed(false),
          ),
        [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: reach.canReadItem,
      };
      return RpcScopeAuthorization.of((effect, { rpc, payload }) => {
        const check = Object.hasOwn(checks, rpc._tag)
          ? checks[rpc._tag as InvitedRpc["_tag"]]
          : undefined;
        // Clients that know nothing of invited people can read a scope they know.
        const denied = Effect.failSync(() =>
          rpcAuthorizationError(
            requiredScopesForRpcCall(rpc._tag as Rpcs["_tag"], payload)[0] ??
              AuthOrchestrationReadScope,
          ),
        );
        return check === undefined
          ? denied
          : Effect.flatMap(check(payload as never), (allowed) => (allowed ? effect : denied));
      });
    }),
  );

export type SubscribeThread<R> = (
  input: OrchestrationV2SubscribeThreadInput,
) => Effect.Effect<
  Stream.Stream<OrchestrationV2ThreadStreamItem, OrchestrationV2GetThreadProjectionError>,
  OrchestrationV2GetThreadProjectionError,
  R
>;

const SHELL_BATCH_SIZE = 256;

const layerHandlers = <R>(
  session: EnvironmentAuth.AuthenticatedSession,
  subscribeThread: SubscribeThread<R>,
) =>
  InvitedRpcGroup.toLayer(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const reach = yield* makeReach(session);
      const store = yield* MultiplayerStore.MultiplayerStore;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const events = yield* OrchestrationEventStore.OrchestrationEventStore;
      const projects = yield* ProjectService.ProjectService;
      const commandOutputs = yield* CommandOutputHub.CommandOutputHub;
      const threadViewers = yield* ThreadViewers.ThreadViewers;
      const multiplayer = yield* Multiplayer.Multiplayer;
      const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const caller = { memberId: reach.id, scopes: session.scopes };

      const describe = Effect.map(serverEnvironment.getDescriptor, (descriptor) => ({
        ...descriptor,
        capabilities: { ...descriptor.capabilities, peerLinks: false },
      }));
      /** Settings are the defaults and folders are placeholders, whatever is set here. */
      const config = Effect.gen(function* () {
        return {
          environment: yield* describe,
          auth: yield* auth.getDescriptor(),
          cwd: "/",
          keybindingsConfigPath: "/",
          keybindings: [],
          issues: [],
          providers: [],
          availableEditors: [],
          observability: {
            logsDirectoryPath: "/",
            localTracingEnabled: false,
            otlpTracesEnabled: false,
            otlpMetricsEnabled: false,
            otlpLogsEnabled: false,
          },
          settings: DEFAULT_SERVER_SETTINGS,
          shellResumeCompletionMarker: true,
          threadResumeCompletionMarker: true,
          threadSnapshotPagination: true,
          serverTime: DateTime.formatIso(yield* DateTime.now),
        } satisfies ServerConfigWire;
      });

      const shellError = (cause: unknown) =>
        new OrchestrationV2GetShellSnapshotError({ message: "Could not list your threads", cause });
      const loadShell = Effect.fn("InvitedRpc.loadShell")(function* () {
        const snapshotSequence = yield* events.latestApplicationSequence;
        const threadIds = yield* reach.shared;
        const shells =
          threadIds.length === 0 ? [] : (yield* threads.getShellSnapshot({ threadIds })).threads;
        const projectIds = [...new Set(shells.map((shell) => shell.projectId))];
        const captainTerms = yield* readCaptainTerms(sql, threadIds);
        return {
          schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
          snapshotSequence,
          eventLogId: events.eventLogId,
          projects:
            projectIds.length === 0
              ? []
              : (yield* projects.listShells({ projectIds })).map(invitedProject),
          threads: shells.map((shell) =>
            invitedThreadShell(captainTerms.get(shell.id) ?? [], shell),
          ),
          archivedThreads: [],
        };
      }, Effect.mapError(shellError));

      /** Cursors are not taken up: a snapshot is a few rows, and a replay would name other threads. */
      const subscribeShell = Effect.fn("InvitedRpc.subscribeShell")(function* (input: {
        readonly requestCompletionMarker?: boolean | undefined;
      }) {
        const changes = yield* PubSub.subscribe(store.changes);
        let threadIds = new Set<string>();
        let projectIds = new Set<string>();
        const snapshot = Effect.map(loadShell(), (loaded): OrchestrationV2ShellStreamItem => {
          threadIds = new Set(loaded.threads.map((thread) => thread.id));
          projectIds = new Set(loaded.projects.map((project) => project.id));
          return { kind: "snapshot", snapshot: loaded };
        });
        const afterSequence = yield* events.latestApplicationSequence.pipe(
          Effect.mapError(shellError),
        );
        const first = yield* snapshot;
        const access = Stream.fromSubscription(changes).pipe(
          Stream.filter((change) => change.type === "access"),
          Stream.map(() => ({ sequence: 0, threadId: undefined })),
        );
        const updates = events
          .streamProjectedApplicationEvents({
            afterSequence,
            filter: (stored) =>
              "aggregateKind" in stored
                ? projectIds.has(stored.aggregateId)
                : stored.event.type === "thread.unarchived" ||
                  (threadIds.has(stored.event.threadId) &&
                    shouldPublishShellApplicationEvent(stored, new Set())),
            // Without a thread, what they can open may have changed and all of it is sent again.
            project: (stored) => ({
              sequence: stored.sequence,
              threadId:
                "aggregateKind" in stored ||
                stored.event.type === "thread.archived" ||
                stored.event.type === "thread.unarchived" ||
                stored.event.type === "thread.deleted"
                  ? undefined
                  : stored.event.threadId,
            }),
          })
          .pipe(Stream.mapError(shellError));
        const live = Stream.merge(access, updates).pipe(
          Stream.groupedWithin(SHELL_BATCH_SIZE, "100 millis"),
          Stream.mapEffect((batch) =>
            Effect.gen(function* () {
              const latest = new Map(
                Array.from(batch, ({ threadId, sequence }) => [threadId, sequence]),
              );
              if (latest.has(undefined)) return [yield* snapshot];
              const readable = yield* reach.shared;
              const items: Array<OrchestrationV2ShellStreamItem> = [];
              for (const [threadId, sequence] of latest) {
                if (threadId === undefined || !readable.includes(threadId)) continue;
                const shell = yield* threads
                  .getThreadShell(threadId)
                  .pipe(Effect.mapError(shellError));
                if (shell === null) continue;
                const captainTerms = yield* readThreadCaptainTerms(sql, threadId).pipe(
                  Effect.mapError(shellError),
                );
                const thread = invitedThreadShell(captainTerms, shell);
                items.push({ kind: "thread.updated", sequence, location: "active", thread });
              }
              return items;
            }),
          ),
          Stream.flattenIterable,
        );
        const marker: ReadonlyArray<OrchestrationV2ShellStreamItem> =
          input.requestCompletionMarker === true
            ? [{ kind: "synchronized", eventLogId: events.eventLogId }]
            : [];
        return Stream.concat(rpcInitialItems([first, ...marker]), live);
      });

      return InvitedRpcGroup.of({
        [WS_METHODS.serverGetConfig]: () => config,
        [WS_METHODS.subscribeServerConfig]: () =>
          Stream.fromEffect(
            Effect.map(config, (config) => ({
              version: 1 as const,
              type: "snapshot" as const,
              config,
            })),
          ).pipe(Stream.concat(Stream.never)),
        [WS_METHODS.subscribeServerLifecycle]: () =>
          Stream.fromEffect(
            Effect.gen(function* () {
              const at = DateTime.formatIso(yield* DateTime.now);
              return {
                version: 1 as const,
                sequence: 1,
                type: "ready" as const,
                payload: { at, environment: yield* describe },
              };
            }),
          ).pipe(Stream.concat(Stream.never)),
        [WS_METHODS.serverProbe]: () =>
          Effect.map(DateTime.now, (now) => ({ serverTime: DateTime.formatIso(now) })),
        // The owner's machine does nothing differently for someone who only watches.
        [WS_METHODS.serverReportClientActivity]: () => Effect.void,
        [WS_METHODS.multiplayerSubscribe]: () => multiplayer.events(caller),
        [WS_METHODS.multiplayerRun]: (action) => multiplayer.run(caller, action),
        [WS_METHODS.assetsCreateUrl]: ({ resource }) => issueAssetUrl({ resource }),
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: (input) =>
          Stream.unwrap(subscribeShell(input)),
        [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input) =>
          Stream.unwrap(
            Effect.gen(function* () {
              yield* threadViewers.view(input.threadId);
              // No cursor: the events a replay sends would tell what the snapshot leaves out.
              const items = yield* subscribeThread({
                threadId: input.threadId,
                requestCompletionMarker: input.requestCompletionMarker === true,
                acceptBoundedSnapshot: input.acceptBoundedSnapshot === true,
                // Not whole turns: a captain's would fold behind a row that is left out here.
                acceptDeferredWork: input.acceptDeferredWork === true,
                acceptCompactItemBodies: input.acceptCompactItemBodies === true,
              });
              const captainTerms = yield* readThreadCaptainTerms(sql, input.threadId).pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationV2GetThreadProjectionError({
                      threadId: input.threadId,
                      message: "Failed to load thread",
                      cause,
                    }),
                ),
              );
              return items.pipe(
                Stream.takeUntil(
                  (item) =>
                    item.kind === "event" &&
                    (item.event.type === "thread.archived" || item.event.type === "thread.deleted"),
                ),
                Stream.map(makeInvitedStreamFilter(captainTerms)),
                Stream.filter((item) => item !== null),
                Stream.interruptWhen(
                  // The stream's own last event says that the thread was put away.
                  Effect.andThen(reach.untilUnreadable(input.threadId), Effect.yieldNow),
                ),
              );
            }),
          ),
        [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: (input) =>
          commandOutputs.subscribe(input).pipe(
            Stream.map((frame) =>
              frame.savedOutputPath ? { ...frame, savedOutputPath: null } : frame,
            ),
            Stream.interruptWhen(reach.untilUnreadable(input.threadId)),
          ),
        [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: (input) =>
          reach.readItem(input).pipe(
            Effect.map((item) => ({ item: item == null ? null : invitedTurnItem(item) })),
            Effect.mapError(
              (cause) =>
                new OrchestrationV2GetThreadProjectionError({
                  threadId: input.threadId,
                  message: "Failed to load turn item",
                  cause,
                }),
            ),
          ),
      });
    }),
  );

/**
 * The server of an invited session's socket, in place of the one with every handler. It takes the
 * middleware of the connection for its instrumentation, and overrides who may call what.
 */
export const layer = <Other, E, R, R2>(
  session: EnvironmentAuth.AuthenticatedSession,
  middleware: Layer.Layer<RpcScopeAuthorization | Other, E, R>,
  subscribeThread: SubscribeThread<R2>,
) =>
  Layer.mergeAll(layerRefusals, layerHandlers(session, subscribeThread)).pipe(
    Layer.merge(layerAuthorization(session).pipe(Layer.provideMerge(middleware))),
  );
