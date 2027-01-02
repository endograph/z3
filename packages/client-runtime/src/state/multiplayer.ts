import {
  type EnvironmentId,
  isUnknownUnionMember,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type Member,
  type MemberId,
  type MemberThread,
  type ModelUpgradeAnswer,
  MultiplayerEvent,
  type MultiplayerPeople,
  type ThreadWatchAction,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "./runtime.ts";

/** Who shares an environment, and whose each thread is. */
export interface MultiplayerState {
  readonly people: MultiplayerPeople;
  readonly threads: ReadonlyMap<ThreadId, MemberThread>;
}

export function applyMultiplayerEvent(
  state: MultiplayerState | null,
  event: MultiplayerEvent,
): MultiplayerState | null {
  // From a newer server.
  if (isUnknownUnionMember(event)) return state;
  switch (event.type) {
    case "snapshot":
      return {
        people: event.people,
        threads: new Map(event.threads.map((thread) => [thread.threadId, thread])),
      };
    case "watch":
    case "modelUpgrades":
    case "access":
    case "invited":
      return state;
    case "people":
      return state && { ...state, people: event.people };
    case "thread":
      return state === null || state.threads.has(event.thread.threadId)
        ? state
        : {
            ...state,
            threads: new Map(state.threads).set(event.thread.threadId, event.thread),
          };
  }
}

/** A thread nobody has on record is shown as the owner's; the server runs no work in it. */
export const memberThreadOf = (state: MultiplayerState, threadId: ThreadId): MemberThread =>
  state.threads.get(threadId) ?? { threadId, memberId: OWNER_MEMBER_ID };

export const memberOf = (state: MultiplayerState, id: MemberId): Member | undefined =>
  state.people.members.find((member) => member.id === id);

/** Whether this person's own agent works in a thread, as in every environment of their own. */
export const isMyThread = (
  shared: ReadonlyMap<EnvironmentId, MultiplayerState>,
  thread: { readonly environmentId: EnvironmentId; readonly id: ThreadId },
): boolean => {
  const state = shared.get(thread.environmentId);
  return state === undefined || memberThreadOf(state, thread.id).memberId === state.people.me;
};

/** Whose thread it is, when it is not this person's own. */
export const otherMemberOf = (
  state: MultiplayerState | null,
  threadId: ThreadId,
): Member | undefined => {
  if (state === null) return undefined;
  const { memberId } = memberThreadOf(state, threadId);
  return memberId === state.people.me ? undefined : memberOf(state, memberId);
};

export type ThreadAccess = Extract<MultiplayerEvent, { readonly type: "access" }>;

const eventOf = <Type extends "access" | "invited">(
  event: MultiplayerEvent,
  type: Type,
): Extract<MultiplayerEvent, { readonly type: Type }> | null =>
  !isUnknownUnionMember(event) && event.type === type
    ? (event as Extract<MultiplayerEvent, { readonly type: Type }>)
    : null;

/** Keeps text for each environment on this device, for `createMultiplayerAtoms`. */
export interface MultiplayerMemory {
  readonly read: (environmentId: EnvironmentId) => string | null;
  readonly write: (environmentId: EnvironmentId, value: string | null) => void;
}

const RememberedSnapshot = Schema.fromJsonString(MultiplayerEvent);
const encodeRemembered = Schema.encodeSync(RememberedSnapshot);
const decodeRemembered = Schema.decodeUnknownOption(RememberedSnapshot);

/** Whose thread is whose. The rest is for a live connection only. */
export function rememberMultiplayer(state: MultiplayerState): string {
  return encodeRemembered({
    type: "snapshot",
    people: {
      shared: true,
      me: state.people.me,
      canManage: false,
      members: state.people.members.map(({ email: _email, ...member }) => member),
      instructions: "",
      links: [],
      apps: [],
    },
    threads: [...state.threads.values()],
  });
}

export function recallMultiplayer(text: string | null): MultiplayerState | null {
  const snapshot = text === null ? null : Option.getOrNull(decodeRemembered(text));
  return snapshot === null ? null : applyMultiplayerEvent(null, snapshot);
}

const rememberInvited = (threadIds: ReadonlyArray<ThreadId>): string =>
  encodeRemembered({ type: "invited", threadIds });

export function recallInvited(text: string | null): ReadonlyArray<ThreadId> | null {
  const event = text === null ? null : Option.getOrNull(decodeRemembered(text));
  return event === null ? null : (eventOf(event, "invited")?.threadIds ?? null);
}

export interface MemberWatches {
  readonly memberId: MemberId;
  readonly seen: ReadonlyMap<ThreadId, number>;
}

export function applyWatchEvent(
  previous: MemberWatches | null,
  event: MultiplayerEvent,
): MemberWatches | null {
  if (isUnknownUnionMember(event)) return previous;
  if (event.type === "snapshot") {
    return event.watches === undefined
      ? null
      : {
          memberId: event.people.me,
          seen: new Map(event.watches.map(({ threadId, seen }) => [threadId, seen])),
        };
  }
  if (event.type !== "watch" || !previous) return previous;
  if ((previous.seen.get(event.threadId) ?? null) === event.seen) return previous;
  const seen = new Map(previous.seen);
  if (event.seen === null) seen.delete(event.threadId);
  else seen.set(event.threadId, event.seen);
  return { memberId: previous.memberId, seen };
}

/** Null for a server that keeps no answers about new models. */
const modelUpgradesOf = (
  previous: ReadonlyArray<ModelUpgradeAnswer> | null,
  event: MultiplayerEvent,
): ReadonlyArray<ModelUpgradeAnswer> | null => {
  if (isUnknownUnionMember(event)) return previous;
  if (event.type === "snapshot") return event.modelUpgrades ?? null;
  return event.type === "modelUpgrades" ? event.answers : previous;
};

/**
 * Asks only servers that say they can share. Until one says what it can do, what this device
 * remembers of it counts.
 */
export const createSharingGate =
  (label: string, configAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>) =>
  <A>(atom: (environmentId: EnvironmentId) => Atom.Atom<A | null>) =>
    Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get): A | null => {
        const config = get(configAtom(environmentId));
        return config === null || config.environment.capabilities.multiplayer === true
          ? get(atom(environmentId))
          : null;
      }).pipe(Atom.withLabel(`${label}-multiplayer:${environmentId}`)),
    );

export function createMultiplayerAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, ER>,
  memory?: MultiplayerMemory,
) {
  const subscription = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:multiplayer",
    tag: WS_METHODS.multiplayerSubscribe,
    transform: (events) =>
      events.pipe(
        Stream.scan(
          (): {
            state: MultiplayerState | null;
            watches: MemberWatches | null;
            modelUpgrades: ReadonlyArray<ModelUpgradeAnswer> | null;
            access: ThreadAccess | null;
            invited: ReadonlyArray<ThreadId> | null;
          } => ({ state: null, watches: null, modelUpgrades: null, access: null, invited: null }),
          (previous, event) => ({
            state: applyMultiplayerEvent(previous.state, event),
            watches: applyWatchEvent(previous.watches, event),
            modelUpgrades: modelUpgradesOf(previous.modelUpgrades, event),
            access: eventOf(event, "access") ?? previous.access,
            invited: eventOf(event, "invited")?.threadIds ?? previous.invited,
          }),
        ),
        Stream.drop(1),
      ),
  });
  const liveAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      Option.getOrNull(AsyncResult.value(get(subscription({ environmentId, input: {} })))),
    ),
  );
  /**
   * Null for a personal environment, one still loading, and a server without sharing. Until the
   * server answers, what this device remembers keeps other people's threads recognizable.
   */
  const stateAtom = Atom.family((environmentId: EnvironmentId) => {
    let saved: MultiplayerState | null = null;
    return Atom.make((get) => {
      const live = get(liveAtom(environmentId));
      if (live?.invited) return null;
      if (!live?.state) return recallMultiplayer(memory?.read(environmentId) ?? null);
      const state = live.state.people.shared ? live.state : null;
      if (
        state === null ||
        state.threads !== saved?.threads ||
        state.people.members !== saved.people.members
      ) {
        saved = state;
        memory?.write(environmentId, state === null ? null : rememberMultiplayer(state));
      }
      return state;
    }).pipe(Atom.withLabel(`environment-multiplayer:${environmentId}`));
  });
  const peopleAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(liveAtom(environmentId))?.state?.people ?? null).pipe(
      Atom.withLabel(`environment-multiplayer-people:${environmentId}`),
    ),
  );
  const accessAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(liveAtom(environmentId))?.access ?? null).pipe(
      Atom.withLabel(`environment-thread-access:${environmentId}`),
    ),
  );
  const invitedThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const live = get(liveAtom(environmentId));
      if (live === null) return recallInvited(memory?.read(environmentId) ?? null);
      if (live.invited !== null) memory?.write(environmentId, rememberInvited(live.invited));
      return live.invited;
    }).pipe(Atom.withLabel(`environment-invited-threads:${environmentId}`)),
  );
  const run = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:multiplayer:run",
    tag: WS_METHODS.multiplayerRun,
  });
  return {
    stateAtom,
    /** Also set in a personal environment. */
    peopleAtom,
    /** Who was let into single threads. Null on a server without that. `threadPeople` reads it. */
    accessAtom,
    /**
     * The threads this person was invited to, where those are all they have. Else null. Remembered,
     * so that an invitation that ended is not taken for an environment of their own.
     */
    invitedThreadsAtom,
    /** Undefined while loading, and null where the server keeps none. */
    modelUpgradesAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => {
        const live = get(liveAtom(environmentId));
        return live?.state ? live.modelUpgrades : undefined;
      }),
    ),
    run,
    watchSync: {
      watchesAtom: Atom.family((environmentId: EnvironmentId) =>
        Atom.make((get) => get(liveAtom(environmentId))?.watches ?? null),
      ),
      permissionAtom: (environmentId: EnvironmentId) =>
        run.permissionAtom(environmentId, { type: "thread.watch" }),
      change: (
        registry: AtomRegistry.AtomRegistry,
        environmentId: EnvironmentId,
        input: ThreadWatchAction,
      ) => runAtomCommand(registry, run, { environmentId, input }),
    },
  };
}
