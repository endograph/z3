import { useAtomValue } from "@effect/atom-react";
import {
  createMemberLinkSourceAtoms,
  linkAsMember,
  type MemberLinkChoice,
  reachableMachine,
} from "@t3tools/client-runtime/state/member-links";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react-native";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "./atom-registry";
import { peerLinkEnvironment } from "./peerLinks";
import { environmentPresentations } from "./presentation";
import { relayEnvironmentDiscovery } from "./relay";
import { multiplayerEnvironment } from "./threads";
import { useAtomCommand } from "./use-atom-command";

const { ownSourceAtom } = createMemberLinkSourceAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  presentationAtom: environmentPresentations.presentationAtom,
  canLinkAtom: peerLinkEnvironment.link.permissionAtom,
  multiplayerAtom: multiplayerEnvironment.stateAtom,
});

export const readReachableMachine = (environmentId: EnvironmentId) =>
  reachableMachine(
    environmentId,
    appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId)),
    appAtomRegistry.get(relayEnvironmentDiscovery.stateValueAtom).environments,
  );

/** The environment from which this person could follow what they were invited to. */
export const useOwnLinkSource = () => useAtomValue(ownSourceAtom);

// The answers are credentials; keep them out of the console.
const QUIET = { reportFailure: false, reportDefect: false } as const;

export function useLinkAsMember() {
  const m = useMessages();
  const run = useAtomCommand(multiplayerEnvironment.run, QUIET);
  const link = useAtomCommand(peerLinkEnvironment.link, QUIET);
  return (choice: MemberLinkChoice, sharedId: EnvironmentId) =>
    linkAsMember(choice, { machine: readReachableMachine(sharedId), run, link, m });
}
