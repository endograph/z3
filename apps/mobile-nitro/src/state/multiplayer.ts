import { useAtomValue } from "@effect/atom-react";
import {
  createMultiplayerAtoms,
  createSharingGate,
  type MultiplayerMemory,
} from "@t3tools/client-runtime/state/multiplayer";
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
};


export const ownOnly = <Item extends { readonly environmentId: EnvironmentId }>(
  atom: Atom.Atom<ReadonlyArray<Item>>,
) => atom;
