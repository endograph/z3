import { useAtomValue } from "@effect/atom-react";
import { linkBatchFailureLabel, linkWithMintedCode } from "@t3tools/client-runtime/link-batch";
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

import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironment, useEnvironment } from "./environments";
import { useMultiplayer } from "./multiplayer";
import { peerLinkEnvironment } from "./peerLinks";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
import { useEnvironmentQuery } from "./query";
import { relayEnvironmentDiscovery } from "./relay";
import { multiplayerEnvironment } from "./threads";
import { useAtomCommand } from "./use-atom-command";

const isPeerLinkError = Schema.is(PeerLinkError);

/** Addresses other machines may reach `sharedId` at, most preferred first. */
function reachableMachine(sharedId: EnvironmentId) {
  const shared = readEnvironment(sharedId);
  return linkableMachines({
    environments: shared === null ? [] : [shared],
    threadEnvironmentId: null,
    links: [],
    connect: appAtomRegistry.get(relayEnvironmentDiscovery.stateValueAtom).environments,
  }).find((candidate) => candidate.environmentId === sharedId);
}

/** Why the last attempt to link to a shared environment failed, for its settings. */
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

/**
 * This person's own environment whose agents could work in a shared one: the one of the computer
 * this app runs on, by name. Null when there is none to name, and no other machine stands in.
 */
export function useMemberLinkSource(sharedId: EnvironmentId | null): MemberLinkSource | null {
  const localId = useAtomValue(localEnvironmentIdAtom);
  const local = useEnvironment(localId);
  const mayLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(localId));
  const isShared = useMultiplayer(localId) !== null;
  return local !== null &&
    local.environmentId !== sharedId &&
    local.connection.phase === "connected" &&
    offersLinkedEnvironments(local.serverConfig) &&
    // An older server ignores `keepExisting` and would replace a link it was told to keep.
    local.serverConfig?.environment.capabilities.multiplayer === true &&
    mayLink &&
    !isShared
    ? { environmentId: local.environmentId, label: local.label }
    : null;
}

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
