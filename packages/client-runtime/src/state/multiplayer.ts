import { type EnvironmentId, type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type Member,
  MemberId,
  type MemberThread,
  MultiplayerEvent,
  type MultiplayerPeople,
  OWNER_MEMBER_ID,
  type SharedServiceOutput,
} from "@t3tools/contracts/multiplayer";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { subscribe } from "../rpc/client.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentThreadState } from "./threadState.ts";

/** Who shares an environment, and which threads are one conversation. */
export interface MultiplayerState {
  readonly people: MultiplayerPeople;
  readonly threads: ReadonlyMap<ThreadId, MemberThread>;
  /** Each person's thread by conversation; the first is the one it started in. */
  readonly conversations: ReadonlyMap<ThreadId, ReadonlyArray<MemberThread>>;
  readonly joined: ReadonlyMap<string, boolean>;
}

const joinKey = (conversationId: ThreadId, memberId: MemberId) =>
  `${conversationId}\u0000${memberId}`;

const addThread = (
  conversations: Map<ThreadId, ReadonlyArray<MemberThread>>,
  thread: MemberThread,
) => {
  const linked = conversations.get(thread.conversationId) ?? [];
  if (linked.some((other) => other.memberId === thread.memberId)) return;
  conversations.set(
    thread.conversationId,
    thread.threadId === thread.conversationId ? [thread, ...linked] : [...linked, thread],
  );
};

export function applyMultiplayerEvent(
  state: MultiplayerState | null,
  event: MultiplayerEvent,
): MultiplayerState | null {
  switch (event.type) {
    case "snapshot": {
      const conversations = new Map<ThreadId, ReadonlyArray<MemberThread>>();
      for (const thread of event.threads) addThread(conversations, thread);
      return {
        people: event.people,
        threads: new Map(event.threads.map((thread) => [thread.threadId, thread])),
        conversations,
        joined: new Map(
          event.participation.map((entry) => [
            joinKey(entry.conversationId, entry.memberId),
            entry.joined,
          ]),
        ),
      };
    }
    case "people":
      return state && { ...state, people: event.people };
    case "thread": {
      if (state === null || state.threads.has(event.thread.threadId)) return state;
      const conversations = new Map(state.conversations);
      addThread(conversations, event.thread);
      return {
        ...state,
        threads: new Map(state.threads).set(event.thread.threadId, event.thread),
        conversations,
      };
    }
    case "participation": {
      const { conversationId, memberId, joined } = event.participation;
      return (
        state && {
          ...state,
          joined: new Map(state.joined).set(joinKey(conversationId, memberId), joined),
        }
      );
    }
  }
}

/** A thread without a record is older than sharing, so it is the owner's and nobody else's. */
export const memberThreadOf = (state: MultiplayerState, threadId: ThreadId): MemberThread =>
  state.threads.get(threadId) ?? { threadId, conversationId: threadId, memberId: OWNER_MEMBER_ID };

export const linkedThreadsOf = (
  state: MultiplayerState,
  threadId: ThreadId,
): ReadonlyArray<MemberThread> => {
  const thread = memberThreadOf(state, threadId);
  return state.conversations.get(thread.conversationId) ?? [thread];
};

/** The one thread of a conversation this person opens: their own, else where it started. */
export const conversationThreadId = (state: MultiplayerState, threadId: ThreadId): ThreadId => {
  const linked = linkedThreadsOf(state, threadId);
  if (linked.length <= 1) return threadId;
  return (
    linked.find((thread) => thread.memberId === state.people.me)?.threadId ??
    memberThreadOf(state, threadId).conversationId
  );
};

export const hasJoined = (
  state: MultiplayerState,
  threadId: ThreadId,
  memberId: MemberId,
): boolean => {
  const thread = memberThreadOf(state, threadId);
  return (
    state.joined.get(joinKey(thread.conversationId, memberId)) ??
    memberThreadOf(state, thread.conversationId).memberId === memberId
  );
};

export const memberOf = (state: MultiplayerState, id: MemberId): Member | undefined =>
  state.people.members.find((member) => member.id === id);

export const participantsOf = (
  state: MultiplayerState,
  threadId: ThreadId,
): ReadonlyArray<Member> =>
  state.people.members.filter((member) => hasJoined(state, threadId, member.id));

const duplicateThreadIds = (state: MultiplayerState): ReadonlySet<ThreadId> => {
  const duplicates = new Set<ThreadId>();
  for (const linked of state.conversations.values()) {
    if (linked.length <= 1) continue;
    const shown = conversationThreadId(state, linked[0]!.threadId);
    for (const thread of linked) if (thread.threadId !== shown) duplicates.add(thread.threadId);
  }
  return duplicates;
};

export type SharedActivity =
  | { readonly type: "message" }
  | { readonly type: "queued" }
  | { readonly type: "working"; readonly detail: string | null }
  | { readonly type: "waiting" }
  | { readonly type: "stopped" }
  /** They put their own thread away, which changes nobody else's. */
  | { readonly type: "settled" };

/** One thing another person or their agent said, for a timeline that shows the conversation. */
export interface SharedTimelineEntry {
  readonly id: string;
  readonly createdAt: string;
  readonly threadId: ThreadId;
  readonly member: Pick<Member, "id" | "name">;
  readonly author: "person" | "agent";
  readonly text: string;
  readonly attachments: number;
  readonly activity: SharedActivity;
  /** The run anyone may stop, while it works or waits. */
  readonly activeRunId: RunId | null;
}

/** What an agent does right now, in the words its own thread uses for the row. */
const describeStep = (item: OrchestrationV2TurnItem | undefined): string | null => {
  if (item === undefined) return null;
  switch (item.type) {
    case "command_execution":
      return item.input ?? null;
    case "file_change":
      return item.title ?? null;
    case "user_message":
    case "assistant_message":
    case "reasoning":
      return null;
    default:
      return "title" in item && typeof item.title === "string" ? item.title : null;
  }
};

/**
 * What a linked thread adds to someone else's timeline: each request a person made and the last
 * thing their agent said about it. The steps in between stay in the thread, which Inspect opens.
 */
export function sharedTimelineEntries(
  projection: OrchestrationV2ThreadProjection,
  member: Pick<Member, "id" | "name">,
): ReadonlyArray<SharedTimelineEntry> {
  const threadId = projection.thread.id;
  const entries: SharedTimelineEntry[] = [];
  for (const message of projection.messages) {
    if (message.role !== "user" || message.createdBy !== "user") continue;
    entries.push({
      id: `shared:${message.id}`,
      createdAt: DateTime.formatIso(message.createdAt),
      threadId,
      member,
      author: "person",
      text: message.text,
      attachments: message.attachments.length,
      activity: { type: "message" },
      activeRunId: null,
    });
  }
  for (const run of projection.runs) {
    if (run.status === "queued") {
      entries.push({
        id: `shared-run:${run.id}`,
        createdAt: DateTime.formatIso(run.requestedAt),
        threadId,
        member,
        author: "agent",
        text: "",
        attachments: 0,
        activity: { type: "queued" },
        activeRunId: null,
      });
      continue;
    }
    const active = run.completedAt === null;
    const reply = projection.messages.findLast(
      (message) => message.role === "assistant" && message.runId === run.id && message.text !== "",
    );
    if (!active && reply === undefined && run.status === "completed") continue;
    const waiting =
      active && projection.runtimeRequests.some((request) => request.status === "pending");
    const step = active
      ? projection.turnItems.findLast(
          (item) => item.runId === run.id && item.type !== "user_message",
        )
      : undefined;
    entries.push({
      id: `shared-run:${run.id}`,
      // A running agent stays at the end; once done it stands where its own thread has the reply.
      createdAt: active
        ? "9999"
        : DateTime.formatIso(reply?.createdAt ?? run.completedAt ?? run.requestedAt),
      threadId,
      member,
      author: "agent",
      text: reply?.text ?? "",
      attachments: 0,
      activity: waiting
        ? { type: "waiting" }
        : active
          ? { type: "working", detail: describeStep(step) }
          : run.status === "completed"
            ? { type: "message" }
            : { type: "stopped" },
      activeRunId: active ? run.id : null,
    });
  }
  // An unused thread settles too, but its person never said anything here to be done with.
  if (
    projection.thread.settledOverride === "settled" &&
    projection.thread.settledAt !== null &&
    entries.length > 0
  ) {
    entries.push({
      id: `shared-settled:${threadId}`,
      createdAt: DateTime.formatIso(projection.thread.settledAt),
      threadId,
      member,
      author: "person",
      text: "",
      attachments: 0,
      activity: { type: "settled" },
      activeRunId: null,
    });
  }
  return entries;
}

const NO_ENTRIES: ReadonlyArray<SharedTimelineEntry> = [];
const NO_DUPLICATES: ReadonlySet<ThreadId> = new Set();
const READ_PEOPLE_TIMEOUT = "15 seconds";
const SERVICE_OUTPUT_LIMIT = 200_000;

/** Keeps text for each environment on this device, for `createMultiplayerAtoms`. */
export interface MultiplayerMemory {
  readonly read: (environmentId: EnvironmentId) => string | null;
  readonly write: (environmentId: EnvironmentId, value: string | null) => void;
}

const RememberedSnapshot = Schema.fromJsonString(MultiplayerEvent);
const encodeRemembered = Schema.encodeSync(RememberedSnapshot);
const decodeRemembered = Schema.decodeUnknownOption(RememberedSnapshot);

/** Who takes part where. Invitations, accounts and services are for a live connection only. */
export function rememberMultiplayer(state: MultiplayerState): string {
  return encodeRemembered({
    type: "snapshot",
    people: {
      shared: true,
      me: state.people.me,
      canManage: false,
      members: state.people.members,
      invites: [],
      accounts: [],
      servicesUser: null,
      services: [],
      instructions: "",
      problem: null,
      links: [],
    },
    threads: [...state.threads.values()],
    participation: [...state.joined].map(([key, joined]) => {
      const [conversationId, memberId] = key.split("\u0000");
      return {
        conversationId: ThreadId.make(conversationId!),
        memberId: MemberId.make(memberId!),
        joined,
      };
    }),
  });
}

export function recallMultiplayer(text: string | null): MultiplayerState | null {
  const snapshot = text === null ? null : Option.getOrNull(decodeRemembered(text));
  return snapshot === null ? null : applyMultiplayerEvent(null, snapshot);
}

export const appendServiceOutput = (shown: string, output: SharedServiceOutput) =>
  output.replace ? output.text : `${shown}${output.text}`.slice(-SERVICE_OUTPUT_LIMIT);

export function createMultiplayerAtoms<R, ER, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, ER>,
  threadStateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>,
  memory?: MultiplayerMemory,
) {
  const subscription = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:multiplayer",
    tag: WS_METHODS.multiplayerSubscribe,
    transform: (events) =>
      events.pipe(
        Stream.scan((): MultiplayerState | null => null, applyMultiplayerEvent),
        Stream.drop(1),
      ),
  });
  /**
   * Null for a personal environment, one still loading, and a server without sharing. Until the
   * server answers, what this device remembers keeps other people's threads recognizable.
   */
  const stateAtom = Atom.family((environmentId: EnvironmentId) => {
    let saved: MultiplayerState | null = null;
    return Atom.make((get) => {
      const live = Option.getOrNull(
        AsyncResult.value(get(subscription({ environmentId, input: {} }))),
      );
      if (live === null) return recallMultiplayer(memory?.read(environmentId) ?? null);
      const state = live.people.shared ? live : null;
      if (
        state === null ||
        state.threads !== saved?.threads ||
        state.joined !== saved.joined ||
        state.people.members !== saved.people.members
      ) {
        saved = state;
        memory?.write(environmentId, state === null ? null : rememberMultiplayer(state));
      }
      return state;
    }).pipe(Atom.withLabel(`environment-multiplayer:${environmentId}`));
  });
  const peopleAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        Option.getOrNull(AsyncResult.value(get(subscription({ environmentId, input: {} }))))
          ?.people ?? null,
    ).pipe(Atom.withLabel(`environment-multiplayer-people:${environmentId}`)),
  );
  const duplicatesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const state = get(stateAtom(environmentId));
      return state === null ? NO_DUPLICATES : duplicateThreadIds(state);
    }).pipe(Atom.withLabel(`environment-multiplayer-duplicates:${environmentId}`)),
  );
  const timelineAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get): ReadonlyArray<SharedTimelineEntry> => {
      const state = get(stateAtom(ref.environmentId));
      if (state === null) return NO_ENTRIES;
      const entries: SharedTimelineEntry[] = [];
      for (const thread of linkedThreadsOf(state, ref.threadId)) {
        // This person's own thread is shown in full; someone else's reads like the rest.
        if (thread.memberId === state.people.me) continue;
        const detail = AsyncResult.getOrElse(
          get(threadStateAtom(ref.environmentId, thread.threadId)),
          () => null,
        );
        const projection = detail === null ? null : Option.getOrNull(detail.data);
        const member = memberOf(state, thread.memberId);
        if (projection === null || member === undefined) continue;
        entries.push(...sharedTimelineEntries(projection, member));
      }
      return entries.length === 0
        ? NO_ENTRIES
        : entries.sort((left, right) =>
            left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0,
          );
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-multiplayer-timeline:${key}`));
  });

  return {
    stateAtom,
    /** Also set in a personal environment, where sharing can be turned on. */
    peopleAtom,
    /** Threads of others in conversations this person sees through another thread. */
    duplicatesAtom,
    /** What the conversation's other people and agents said, oldest first. */
    timelineAtom: (ref: ScopedThreadRef) => timelineAtomFamily(threadKey(ref)),
    serviceOutput: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:multiplayer:service-output",
      tag: WS_METHODS.multiplayerServiceOutput,
      idleTtlMs: 0,
      transform: (chunks) =>
        chunks.pipe(
          Stream.scan(() => "", appendServiceOutput),
          Stream.drop(1),
        ),
    }),
    /** Who is in an environment this client just added, or null when it does not say in time. */
    readPeople: createEnvironmentCommand(runtime, {
      label: "environment-data:multiplayer:read-people",
      execute: () =>
        subscribe(WS_METHODS.multiplayerSubscribe, {}).pipe(
          Stream.filterMap((event) =>
            event.type === "snapshot" ? Result.succeed(event.people) : Result.fail(event),
          ),
          Stream.runHead,
          Effect.map(Option.getOrNull),
          Effect.timeoutOrElse({
            duration: READ_PEOPLE_TIMEOUT,
            orElse: () => Effect.succeed(null),
          }),
        ),
    }),
    run: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:multiplayer:run",
      tag: WS_METHODS.multiplayerRun,
    }),
  };
}
