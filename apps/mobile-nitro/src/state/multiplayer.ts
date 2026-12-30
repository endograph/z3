import { useAtomValue } from "@effect/atom-react";
import {
  createMultiplayerAtoms,
  createSharingGate,
  type MultiplayerMemory,
} from "@t3tools/client-runtime/state/multiplayer";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { createInvitationAtoms } from "@t3tools/client-runtime/state/thread-sharing";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { clearWhenEnvironmentRemoved } from "../connection/environmentOwnedData.ts";
import { connectionAtomRuntime } from "../connection/runtime.ts";
import { t3Platform } from "../platform/native.ts";
import { environmentCatalog } from "./environmentCatalog.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";

const file = (environmentId: EnvironmentId) =>
  `multiplayer/${encodeURIComponent(environmentId)}.json`;
let saving: Promise<void> = Promise.resolve();
// The server says all of this again once it is connected, so a failed save is not worth a report.
const save = (change: () => Promise<void>) => {
  saving = saving.then(change).catch(() => undefined);
  return saving;
};
const memory: MultiplayerMemory = {
  read: (environmentId) => {
    try {
      return t3Platform().readCacheFileSync(file(environmentId)) ?? null;
    } catch {
      return null;
    }
  },
  write: (environmentId, value) =>
    void save(() =>
      value === null
        ? t3Platform().removeCacheFiles(file(environmentId))
        : t3Platform().writeCacheFile(file(environmentId), value),
    ),
};
clearWhenEnvironmentRemoved((environmentId) =>
  save(() => t3Platform().removeCacheFiles(file(environmentId))),
);

const server = createMultiplayerAtoms(connectionAtomRuntime, memory);
const whereSupported = createSharingGate("nitro", serverEnvironment.configValueAtom);

/** Who shares each environment, and who was let into single threads. */
export const multiplayerEnvironment = {
  ...server,
  stateAtom: whereSupported(server.stateAtom),
  accessAtom: whereSupported(server.accessAtom),
  invitedThreadsAtom: whereSupported(server.invitedThreadsAtom),
};

export const invitations = createInvitationAtoms({
  label: "nitro",
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  invitedThreadsAtom: multiplayerEnvironment.invitedThreadsAtom,
});

/** The commons this person is in. */
export const sharedEnvironmentIdsAtom = Atom.make((get) =>
  [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].filter(
    (environmentId) => get(multiplayerEnvironment.stateAtom(environmentId)) !== null,
  ),
).pipe(Atom.withLabel("nitro-shared-environment-ids"));

/** Whether there is nothing to work in or read any more: the owners took back every invitation. */
export const everythingEndedAtom = Atom.make((get) =>
  [...get(invitations.environmentsAtom).keys()].every((id) => get(invitations.accessEndedAtom(id))),
).pipe(Atom.withLabel("nitro-invitations-ended"));

/** `atom` without what belongs to an environment this person has only invitations to. */
export const ownOnly = <Item extends { readonly environmentId: EnvironmentId }>(
  atom: Atom.Atom<ReadonlyArray<Item>>,
) =>
  Atom.make((get) => {
    const items = get(atom);
    const invited = get(invitations.environmentsAtom);
    return invited.size === 0
      ? items
      : items.filter(({ environmentId }) => !invited.has(environmentId));
  });

/** Whether this person has nothing in the environment but threads they were invited to. */
export const useIsInvited = (environmentId: EnvironmentId): boolean =>
  useAtomValue(invitations.environmentsAtom, (invited) => invited.has(environmentId));

/** Environments this app has access of its own to. */
export const readOwnEnvironmentIds = () => appAtomRegistry.get(invitations.ownEnvironmentIdsAtom);

/** Whether the owner took back what this person was invited to here. */
export const useAccessEnded = (environmentId: EnvironmentId) =>
  useAtomValue(invitations.accessEndedAtom(environmentId));

/** Whether this person may no longer open one thread, though others here may still be shared. */
export const useThreadAccessEnded = (threadRef: ScopedThreadRef) =>
  useAtomValue(invitations.threadAccessEndedAtom(threadRef));
