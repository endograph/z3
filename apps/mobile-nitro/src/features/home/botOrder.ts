import { createBotOrder, createStoredBotOrderAtom } from "@t3tools/client-runtime/state/bot-order";

import { t3Platform } from "../../platform/native.ts";
import { invitations, multiplayerEnvironment } from "../../state/multiplayer.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import { connectedEnvironmentIdsAtom } from "../../state/threadList.ts";
import { environmentThreadShells, threadEnvironment } from "../../state/threads.ts";
import { sharedPeople } from "./WorkspacesScreen.tsx";

const file = "bot-order.json";
export const botOrder = createBotOrder({
  registry: appAtomRegistry,
  localAtom: createStoredBotOrderAtom({
    read: () => t3Platform().readCacheFileSync(file),
    write: (json) => t3Platform().writeCacheFile(file, json),
  }),
  threadsAtom: environmentThreadShells.quietThreadShellsAtom,
  connectedEnvironmentIdsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  peopleAtom: multiplayerEnvironment.peopleAtom,
  sharedEnvironmentsAtom: sharedPeople,
  invitedEnvironmentsAtom: invitations.environmentsAtom,
  setTag: threadEnvironment.setTag,
});
