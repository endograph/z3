import { unsupportedEnrollment } from "@t3tools/client-runtime/member-people";
import { useAtomValue } from "@effect/atom-react";
import { type MemberLinkStanding, memberLinkStanding } from "@t3tools/client-runtime/member-link";
import {
  createMemberLinkSourceAtoms,
  linkAsMember,
  linkPersonalHubOnJoin,
  reachableMachine,
  type MemberLinkChoice,
  type MemberLinkOutcome,
  type MemberLinkSource,
} from "@t3tools/client-runtime/state/member-links";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { toastManager } from "../components/ui/toast";
import { useGT, useMessages } from "gt-react";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { peerLinkEnvironment } from "./peerLinks";
import { environmentPresentations } from "./presentation";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
import { useEnvironmentQuery } from "./query";
import { relayEnvironmentDiscovery } from "./relay";
import { multiplayerEnvironment } from "./threads";
import { useAtomCommand } from "./use-atom-command";

export const readReachableMachine = (environmentId: EnvironmentId) =>
  reachableMachine(
    environmentId,
    appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId)),
    appAtomRegistry.get(relayEnvironmentDiscovery.stateValueAtom).environments,
  );

/** Why the last attempt to link to a commons failed, for its settings. */
const linkFailureAtom = Atom.family((sharedId: EnvironmentId) =>
  Atom.make<string | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`member-link-failure:${sharedId}`),
  ),
);
const NO_FAILURE = Atom.make(null);

const NO_SOURCE = Atom.make((): MemberLinkSource | null => null);
const { sourceAtom, ownSourceAtom, enrollmentSourcesAtom } = createMemberLinkSourceAtoms({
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
export const useEnrollmentSources = () => useAtomValue(enrollmentSourcesAtom);
export const useOwnLinkSource = () => useAtomValue(ownSourceAtom);

/** What both sides know of the link from `source`. */
export function useMemberLinkStanding(
  sharedId: EnvironmentId,
  source: MemberLinkSource | null,
): MemberLinkStanding {
  const people = useAtomValue(multiplayerEnvironment.peopleAtom(sharedId));
  const held = useEnvironmentQuery(
    source ? peerLinkEnvironment.list({ environmentId: source.environmentId, input: {} }) : null,
  );
  if (!source) return { kind: "unknown" };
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
      machine: readReachableMachine(sharedId),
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

/** Links this person's personal environment to a newly joined commons once it connects. */
export function useLinkPersonalHubOnJoin() {
  const link = useLinkAsMember();
  const gt = useGT();
  const m = useMessages();
  return function attempt(
    sharedId: EnvironmentId,
    source: MemberLinkSource,
    replaceExisting = false,
  ) {
    return linkPersonalHubOnJoin({
      heldLinks: peerLinkEnvironment.list({ environmentId: source.environmentId, input: {} }),
      replaceExisting,
      registry: appAtomRegistry,
      sharedId,
      source,
      peopleAtom: multiplayerEnvironment.peopleAtom,
      presentationAtom: environmentPresentations.presentationAtom,
      readMachine: readReachableMachine,
      link,
    }).then((outcome) => {
      if (outcome?.kind === "unsupported") {
        toastManager.add({ type: "info", title: m(unsupportedEnrollment) });
        return;
      }
      if (outcome?.kind === "linked") return;
      const kept = outcome?.kind === "kept";
      const id = toastManager.add({
        type: kept ? "info" : "error",
        title: kept
          ? gt`Existing link kept`
          : gt`Joined, but could not link ${{ source: source.label }}`,
        description: kept
          ? gt`Update the existing link to add your other devices?`
          : outcome?.kind === "failed"
            ? outcome.reason
            : gt`Check both connections and server versions.`,
        actionProps: {
          children: kept ? gt`Replace link` : gt`Retry`,
          onClick: () => {
            toastManager.close(id);
            void attempt(sharedId, source, kept);
          },
        },
      });
    });
  };
}
