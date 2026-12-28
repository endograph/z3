import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type Member,
  type MemberId,
  type MemberThread,
  MultiplayerEvent,
  type MultiplayerPeople,
  OWNER_MEMBER_ID,
  type SharedServiceOutput,
} from "@t3tools/contracts/multiplayer";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { subscribe } from "../rpc/client.ts";
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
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
  switch (event.type) {
    case "snapshot":
      return {
        people: event.people,
        threads: new Map(event.threads.map((thread) => [thread.threadId, thread])),
      };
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

/** A thread without a record is older than sharing, so it is the owner's and nobody else's. */
export const memberThreadOf = (state: MultiplayerState, threadId: ThreadId): MemberThread =>
  state.threads.get(threadId) ?? { threadId, memberId: OWNER_MEMBER_ID };

export const memberOf = (state: MultiplayerState, id: MemberId): Member | undefined =>
  state.people.members.find((member) => member.id === id);

/** Whose thread it is, when it is not this person's own. */
export const otherMemberOf = (
  state: MultiplayerState | null,
  threadId: ThreadId,
): Member | undefined => {
  if (state === null) return undefined;
  const { memberId } = memberThreadOf(state, threadId);
  return memberId === state.people.me ? undefined : memberOf(state, memberId);
};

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

/** Whose thread is whose. Invitations, accounts and services are for a live connection only. */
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
  });
}

export function recallMultiplayer(text: string | null): MultiplayerState | null {
  const snapshot = text === null ? null : Option.getOrNull(decodeRemembered(text));
  return snapshot === null ? null : applyMultiplayerEvent(null, snapshot);
}

export const appendServiceOutput = (shown: string, output: SharedServiceOutput) =>
  output.replace ? output.text : `${shown}${output.text}`.slice(-SERVICE_OUTPUT_LIMIT);

export function createMultiplayerAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, ER>,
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
  return {
    stateAtom,
    /** Also set in a personal environment, where sharing can be turned on. */
    peopleAtom,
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
