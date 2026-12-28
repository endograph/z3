import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  MemberLinkAccess,
  MultiplayerAction,
  MultiplayerActionResult,
} from "@t3tools/contracts/multiplayer";
import { type PeerLinkCreateInput, PeerLinkError } from "@t3tools/contracts/peerLink";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { type M, msg } from "gt-i18n";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import { linkBatchFailureLabel, linkWithMintedCode } from "../linkBatch.ts";
import {
  linkableMachines,
  type LinkableMachine,
  offersLinkedEnvironments,
} from "../linkRequest.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import type { MultiplayerState } from "./multiplayer.ts";
import { type AtomCommandResult, squashAtomCommandFailure } from "./runtime.ts";

const isPeerLinkError = Schema.is(PeerLinkError);

export interface MemberLinkSource {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

/** This person's own environments whose agents could work or read in someone else's. */
export function createMemberLinkSourceAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly presentationAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentPresentation | null>;
  readonly canLinkAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  readonly multiplayerAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerState | null>;
  /** The computer the app runs on, which comes first. */
  readonly localIdAtom?: Atom.Atom<EnvironmentId | null>;
}) {
  const sourceAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): MemberLinkSource | null => {
      const own = get(input.presentationAtom(environmentId));
      return own !== null &&
        own.connection.phase === "connected" &&
        offersLinkedEnvironments(own.serverConfig) &&
        // An older server ignores `keepExisting` and would replace a link it was told to keep.
        own.serverConfig?.environment.capabilities.multiplayer === true &&
        get(input.canLinkAtom(environmentId)) &&
        get(input.multiplayerAtom(environmentId)) === null
        ? { environmentId, label: own.entry.target.label }
        : null;
    }).pipe(
      Atom.withEquality(
        (left: MemberLinkSource | null, right: MemberLinkSource | null) =>
          left?.environmentId === right?.environmentId && left?.label === right?.label,
      ),
      Atom.withLabel(`member-link-source:${environmentId}`),
    ),
  );
  return {
    sourceAtom,
    /** The one from which this person could follow what they were invited to. */
    ownSourceAtom: Atom.make((get) => {
      const localId = input.localIdAtom === undefined ? null : get(input.localIdAtom);
      const ids = enabledEnvironmentIds(get(input.catalogValueAtom));
      for (const id of localId === null ? ids : [localId, ...ids]) {
        const source = get(sourceAtom(id));
        if (source !== null) return source;
      }
      return null;
    }).pipe(Atom.withLabel("member-link-source:own")),
  };
}

/** One saved environment with the addresses other machines may reach it at, most preferred first. */
export const reachableMachine = (
  environmentId: EnvironmentId,
  presentation: EnvironmentPresentation | null,
  connect: Parameters<typeof linkableMachines>[0]["connect"],
): LinkableMachine | undefined =>
  presentation === null
    ? undefined
    : linkableMachines({
        environments: [{ ...presentation, environmentId }],
        threadEnvironmentId: null,
        links: [],
        connect,
      }).find((machine) => machine.environmentId === environmentId);

export type MemberLinkOutcome =
  | { readonly kind: "linked" }
  /** The environment got another link first, and kept it. */
  | { readonly kind: "kept" }
  | { readonly kind: "failed"; readonly reason: string };

export interface MemberLinkChoice {
  readonly source: MemberLinkSource;
  readonly access: MemberLinkAccess;
  /** They were told that a link exists and agreed to replace it. */
  readonly replaces: boolean;
}

/**
 * Lets the source's agents work or read in `machine` as this person. The choice may be minutes old
 * by now, so unless it was to replace a link, one made meanwhile stays.
 */
export async function linkAsMember(
  { source, access, replaces }: MemberLinkChoice,
  input: {
    /** Undefined when the app does not know it. */
    readonly machine: LinkableMachine | undefined;
    readonly run: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: MultiplayerAction;
    }) => Promise<AtomCommandResult<MultiplayerActionResult, unknown>>;
    readonly link: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: PeerLinkCreateInput;
    }) => Promise<AtomCommandResult<unknown, unknown>>;
    readonly m: M;
  },
): Promise<MemberLinkOutcome> {
  const { machine, m } = input;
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
      const begun = await input.run({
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
    link: async (created) => {
      const linked = await input.link({
        environmentId: source.environmentId,
        input: replaces ? created : { ...created, keepExisting: true },
      });
      if (linked._tag === "Success") return Result.succeed(linked.value);
      const error = squashAtomCommandFailure(linked);
      kept = isPeerLinkError(error) && error.reason === "already_linked";
      return Result.fail(error);
    },
  });
  if (outcome.kind === "linked") return outcome;
  return kept
    ? { kind: "kept" }
    : { kind: "failed", reason: outcome.detail ?? linkBatchFailureLabel(outcome.failure, m) };
}
