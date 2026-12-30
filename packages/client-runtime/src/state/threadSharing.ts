import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { createMultiplayerAtoms } from "./multiplayer.ts";
import { anonymousLinkDenial, hasAccessEnded, sharedWithMe } from "./threadAccess.ts";
import type { createThreadWatches } from "./threadWatches.ts";

type MultiplayerAtoms = ReturnType<typeof createMultiplayerAtoms>;

const NO_INVITATIONS: ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadId>> = new Map();

/** What this person was invited to, among the environments their app uses. */
export function createInvitationAtoms(input: {
  readonly label: string;
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, unknown>>;
  readonly invitedThreadsAtom: MultiplayerAtoms["invitedThreadsAtom"];
}) {
  const { label } = input;
  /** Environments where they have nothing but the threads they were invited to. */
  const environmentsAtom = Atom.make((get) => {
    const invited = new Map<EnvironmentId, ReadonlyArray<ThreadId>>();
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const threadIds = get(input.invitedThreadsAtom(environmentId));
      if (threadIds !== null) invited.set(environmentId, threadIds);
    }
    return invited.size === 0 ? NO_INVITATIONS : invited;
  }).pipe(Atom.withLabel(`${label}-invited-environments`));
  /** Whether the owner took back everything they were invited to in an environment. */
  const accessEndedAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      hasAccessEnded(
        get(input.invitedThreadsAtom(environmentId)),
        AsyncResult.getOrElse(
          get(input.connectionStateAtom(environmentId)),
          () => AVAILABLE_CONNECTION_STATE,
        ),
      ),
    ).pipe(Atom.withLabel(`${label}-access-ended:${environmentId}`)),
  );
  const threadAccessEnded = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get) => {
      const threadIds = get(environmentsAtom).get(environmentId);
      return (
        get(accessEndedAtom(environmentId)) ||
        (threadIds !== undefined && !threadIds.includes(threadId))
      );
    }).pipe(Atom.withLabel(`${label}-thread-access-ended:${key}`));
  });
  /** Environments the app has access of its own to. */
  const ownEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
    const invited = get(environmentsAtom);
    return [...enabledEnvironmentIds(get(input.catalogValueAtom))].filter((id) => !invited.has(id));
  }).pipe(Atom.withLabel(`${label}-own-environments`));
  return {
    environmentsAtom,
    accessEndedAtom,
    /** The same for one thread, though others there may still be shared. */
    threadAccessEndedAtom: (ref: ScopedThreadRef) => threadAccessEnded(threadKey(ref)),
    ownEnvironmentIdsAtom,
    /** Whether the app has no environment to work in, only threads other people shared. */
    hasOnlyInvitationsAtom: Atom.make(
      (get) => get(environmentsAtom).size > 0 && get(ownEnvironmentIdsAtom).length === 0,
    ).pipe(Atom.withLabel(`${label}-only-invitations`)),
  };
}

/** What a thread list has under "Shared with you", newest first. */
export const createSharedWithYouAtom = (input: {
  readonly invitations: Pick<
    ReturnType<typeof createInvitationAtoms>,
    "accessEndedAtom" | "environmentsAtom"
  >;
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly watchedRowsAtom: ReturnType<typeof createThreadWatches>["rowsAtom"];
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
}) =>
  Atom.make((get) => {
    const invited = get(input.invitations.environmentsAtom);
    if (invited.size === 0) return [];
    const watched = new Set(get(input.watchedRowsAtom).map(({ ref }) => threadKey(ref)));
    const { entries } = get(input.catalogValueAtom);
    return sharedWithMe(
      get(input.threadShellsAtom),
      (environmentId) =>
        invited.has(environmentId) && !get(input.invitations.accessEndedAtom(environmentId)),
    )
      .filter(({ environmentId, id }) => !watched.has(threadKey({ environmentId, threadId: id })))
      .map((thread) => ({
        ref: { environmentId: thread.environmentId, threadId: thread.id },
        thread,
        environment: entries.get(thread.environmentId)?.target.label ?? "",
      }));
  }).pipe(Atom.withLabel("shared-with-you"));

/** Where someone else opens an environment, and whether nothing but its own machine can. */
export interface InviteAddress {
  readonly url: string;
  readonly isLocalOnly: boolean;
}

export function inviteAddress(reachable: ReadonlyArray<string>, fallback: string): InviteAddress {
  const url = reachable.find((candidate) => candidate.startsWith("https:")) ?? reachable[0];
  return url === undefined ? { url: fallback, isLocalOnly: true } : { url, isLocalOnly: false };
}

/** Whether "Share…" has anything to show: someone can be let in, or a commons already is. */
export const createCanShareThreadAtom = (input: {
  readonly multiplayer: Pick<MultiplayerAtoms, "accessAtom" | "stateAtom">;
  readonly configAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly guestSharePermissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
}) =>
  Atom.family((environmentId: EnvironmentId | null) =>
    Atom.make((get) => {
      if (environmentId === null) return false;
      if (get(input.multiplayer.stateAtom(environmentId)) !== null) return true;
      const access = get(input.multiplayer.accessAtom(environmentId));
      if (access !== null) return access.canShare;
      // An older server has one anonymous link per thread and nothing else.
      const config = get(input.configAtom(environmentId));
      return (
        get(input.guestSharePermissionAtom(environmentId)) &&
        config !== null &&
        anonymousLinkDenial(config) === null
      );
    }).pipe(Atom.withLabel(`thread-sharing:available:${environmentId}`)),
  );

/** Everyone let into single threads of several environments whose sharing this person manages. */
export function createThreadAccessListAtom(multiplayer: Pick<MultiplayerAtoms, "accessAtom">) {
  const family = Atom.family((ids: string) =>
    Atom.make((get) =>
      (JSON.parse(ids) as ReadonlyArray<EnvironmentId>).flatMap((environmentId) => {
        const access = get(multiplayer.accessAtom(environmentId));
        return access?.canShare
          ? access.entries.map((entry) => ({
              key: `${environmentId}:${entry.id}`,
              environmentId,
              entry,
            }))
          : [];
      }),
    ).pipe(Atom.withLabel(`thread-sharing:access-list:${ids}`)),
  );
  return (environmentIds: ReadonlyArray<EnvironmentId>) => family(JSON.stringify(environmentIds));
}
