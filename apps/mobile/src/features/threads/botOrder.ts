import { createBotOrder, createStoredBotOrderAtom } from "@t3tools/client-runtime/state/bot-order";
import { File, Paths } from "expo-file-system";

import { writeFileAtomically } from "../../lib/atomic-file";
import { appAtomRegistry } from "../../state/atom-registry";
import { invitations } from "../../state/invitations";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import {
  environmentThreadShells,
  multiplayerEnvironment,
  threadEnvironment,
} from "../../state/threads";
import { sharedEnvironmentsAtom } from "../multiplayer/useMultiplayer";

const file = () => new File(Paths.document, "bot-order.json");
export const botOrder = createBotOrder({
  registry: appAtomRegistry,
  localAtom: createStoredBotOrderAtom({
    read: () => file().textSync(),
    write: (json) => writeFileAtomically(file(), json),
  }),
  threadsAtom: environmentThreadShells.quietThreadShellsAtom,
  connectedEnvironmentIdsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  peopleAtom: multiplayerEnvironment.peopleAtom,
  sharedEnvironmentsAtom,
  invitedEnvironmentsAtom: invitations.environmentsAtom,
  setTag: threadEnvironment.setTag,
});
