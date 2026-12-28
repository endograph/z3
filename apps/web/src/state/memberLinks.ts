import { useAtomValue } from "@effect/atom-react";
import { linkableMachines } from "@t3tools/client-runtime/link-request";
import { type MemberLinkStanding, memberLinkStanding } from "@t3tools/client-runtime/member-link";
import {
  createMemberLinkSourceAtoms,
  linkAsMember,
  type MemberLinkChoice,
  type MemberLinkOutcome,
  type MemberLinkSource,
} from "@t3tools/client-runtime/state/member-links";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironment } from "./environments";
import { peerLinkEnvironment } from "./peerLinks";
import { environmentPresentations } from "./presentation";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
import { useEnvironmentQuery } from "./query";
import { relayEnvironmentDiscovery } from "./relay";
import { multiplayerEnvironment } from "./threads";
import { useAtomCommand } from "./use-atom-command";

/** Addresses other machines may reach `sharedId` at, most preferred first. */
export function reachableMachine(sharedId: EnvironmentId) {
  const shared = readEnvironment(sharedId);
  return linkableMachines({
    environments: shared === null ? [] : [shared],
    threadEnvironmentId: null,
    links: [],
    connect: appAtomRegistry.get(relayEnvironmentDiscovery.stateValueAtom).environments,
  }).find((candidate) => candidate.environmentId === sharedId);
}

/** Why the last attempt to link to a commons failed, for its settings. */
const linkFailureAtom = Atom.family((sharedId: EnvironmentId) =>
  Atom.make<string | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`member-link-failure:${sharedId}`),
  ),
);
const NO_FAILURE = Atom.make(null);

const NO_SOURCE = Atom.make((): MemberLinkSource | null => null);
const { sourceAtom, ownSourceAtom } = createMemberLinkSourceAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  presentationAtom: environmentPresentations.presentationAtom,
  canLinkAtom: peerLinkEnvironment.link.permissionAtom,
  multiplayerAtom: multiplayerEnvironment.stateAtom,
  localIdAtom: localEnvironmentIdAtom,
});

/**
 * This person's own environment whose agents could work in a commons: the one of the computer
 * this app runs on, by name. Null when there is none to name, and no other machine stands in.
 */
export function useMemberLinkSource(sharedId: EnvironmentId | null): MemberLinkSource | null {
  const localId = useAtomValue(localEnvironmentIdAtom);
  const source = useAtomValue(localId === null ? NO_SOURCE : sourceAtom(localId));
  return localId === sharedId ? null : source;
}

/** The environment from which this person could follow what they were invited to, this computer's first. */
export const useOwnLinkSource = () => useAtomValue(ownSourceAtom);

/** What both sides know of the link from `source`. */
export function useMemberLinkStanding(
  sharedId: EnvironmentId,
  source: MemberLinkSource,
): MemberLinkStanding {
  const people = useAtomValue(multiplayerEnvironment.peopleAtom(sharedId));
  const held = useEnvironmentQuery(
    peerLinkEnvironment.list({ environmentId: source.environmentId, input: {} }),
  );
  return memberLinkStanding({
    sourceId: source.environmentId,
    sharedId,
    held: held.data?.links ?? null,
    known: people?.links ?? null,
  });
}

export const useMemberLinkFailure = (sharedId: EnvironmentId | null) =>
  useAtomValue(sharedId === null ? NO_FAILURE : linkFailureAtom(sharedId));

/** `linkAsMember` with this app's connections, keeping why it failed for the settings. */
export function useLinkAsMember() {
  const m = useMessages();
  const run = useAtomCommand(multiplayerEnvironment.run, {
    // The answer is a credential; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const link = useAtomCommand(peerLinkEnvironment.link, {
    reportFailure: false,
    reportDefect: false,
  });
  return async (choice: MemberLinkChoice, sharedId: EnvironmentId): Promise<MemberLinkOutcome> => {
    const outcome = await linkAsMember(choice, {
      machine: reachableMachine(sharedId),
      run,
      link,
      m,
    });
    if (outcome.kind === "kept") {
      appAtomRegistry.refresh(
        peerLinkEnvironment.list({ environmentId: choice.source.environmentId, input: {} }),
      );
    }
    appAtomRegistry.set(
      linkFailureAtom(sharedId),
      outcome.kind === "failed" ? outcome.reason : null,
    );
    return outcome;
  };
}
