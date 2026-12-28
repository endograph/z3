import { useAtomValue } from "@effect/atom-react";
import { linkBatchFailureLabel, linkWithMintedCode } from "@t3tools/client-runtime/link-batch";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { linkableMachines, offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { type MemberLinkStanding, memberLinkStanding } from "@t3tools/client-runtime/member-link";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MemberLinkAccess } from "@t3tools/contracts/multiplayer";
import { PeerLinkError } from "@t3tools/contracts/peerLink";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages } from "gt-react";
import { shallow } from "zustand/shallow";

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

const isPeerLinkError = Schema.is(PeerLinkError);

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

export interface MemberLinkSource {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

const linkSourceAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): MemberLinkSource | null => {
    const own = get(environmentPresentations.presentationsAtom).get(environmentId);
    return own !== undefined &&
      own.connection.phase === "connected" &&
      offersLinkedEnvironments(own.serverConfig) &&
      // An older server ignores `keepExisting` and would replace a link it was told to keep.
      own.serverConfig?.environment.capabilities.multiplayer === true &&
      get(peerLinkEnvironment.link.permissionAtom(environmentId)) &&
      get(multiplayerEnvironment.stateAtom(environmentId)) === null
      ? { environmentId, label: own.entry.target.label }
      : null;
  }).pipe(
    Atom.withEquality(shallow<MemberLinkSource | null>),
    Atom.withLabel(`member-link-source:${environmentId}`),
  ),
);
const NO_SOURCE = Atom.make((): MemberLinkSource | null => null);

const ownLinkSourceAtom = Atom.make((get) => {
  const localId = get(localEnvironmentIdAtom);
  const ids = enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom));
  for (const id of localId === null ? ids : [localId, ...ids]) {
    const source = get(linkSourceAtom(id));
    if (source !== null) return source;
  }
  return null;
}).pipe(Atom.withLabel("member-link-source:own"));

/**
 * This person's own environment whose agents could work in a commons: the one of the computer
 * this app runs on, by name. Null when there is none to name, and no other machine stands in.
 */
export function useMemberLinkSource(sharedId: EnvironmentId | null): MemberLinkSource | null {
  const localId = useAtomValue(localEnvironmentIdAtom);
  const source = useAtomValue(localId === null ? NO_SOURCE : linkSourceAtom(localId));
  return localId === sharedId ? null : source;
}

/** The environment from which this person could follow what they were invited to, this computer's first. */
export const useOwnLinkSource = () => useAtomValue(ownLinkSourceAtom);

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

export type MemberLinkOutcome =
  | { readonly kind: "linked" }
  /** The environment got another link first, and kept it. */
  | { readonly kind: "kept" }
  | { readonly kind: "failed"; readonly reason: string };

interface MemberLinkChoice {
  readonly source: MemberLinkSource;
  readonly access: MemberLinkAccess;
  /** They were told that a link exists and agreed to replace it. */
  readonly replaces: boolean;
}

/**
 * Lets the source's agents work in `sharedId` as this person. The choice may be minutes old by
 * now, so unless it was to replace a link, one made meanwhile stays.
 */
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
  return async (
    { source, access, replaces }: MemberLinkChoice,
    sharedId: EnvironmentId,
  ): Promise<MemberLinkOutcome> => {
    const machine = reachableMachine(sharedId);
    const attempt = async (): Promise<MemberLinkOutcome> => {
      if (machine === undefined || machine.urls.length === 0) {
        return {
          kind: "failed",
          reason: m(msg("This app has no address for it that another machine can reach.")),
        };
      }
      let kept = false;
      const outcome = await linkWithMintedCode({
        machine,
        access,
        mint: async (environmentId) => {
          const begun = await run({
            environmentId,
            input: {
              type: "link.begin",
              environmentId: source.environmentId,
              label: source.label.slice(0, 120),
              access,
            },
          });
          return begun._tag === "Success" && begun.value.token !== undefined
            ? Result.succeed(begun.value.token)
            : Result.fail(begun);
        },
        link: async (input) => {
          const linked = await link({
            environmentId: source.environmentId,
            input: replaces ? input : { ...input, keepExisting: true },
          });
          if (linked._tag === "Success") return Result.succeed(linked.value);
          const error = squashAtomCommandFailure(linked);
          kept = isPeerLinkError(error) && error.reason === "already_linked";
          return Result.fail(error);
        },
      });
      if (outcome.kind === "linked") return outcome;
      if (kept) {
        appAtomRegistry.refresh(
          peerLinkEnvironment.list({ environmentId: source.environmentId, input: {} }),
        );
        return { kind: "kept" };
      }
      return {
        kind: "failed",
        reason: outcome.detail ?? linkBatchFailureLabel(outcome.failure, m),
      };
    };
    const outcome = await attempt();
    appAtomRegistry.set(
      linkFailureAtom(sharedId),
      outcome.kind === "failed" ? outcome.reason : null,
    );
    return outcome;
  };
}
