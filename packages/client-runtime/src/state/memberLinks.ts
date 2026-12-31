import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  MemberLinkAccess,
  MultiplayerAction,
  MultiplayerActionResult,
  MultiplayerPeople,
} from "@t3tools/contracts/multiplayer";
import { type PeerLinkCreateInput, PeerLinkError } from "@t3tools/contracts/peerLink";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, msg } from "gt-i18n";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { memberLinkStanding, MEMBER_LINK_DEFAULT_ACCESS } from "../memberLink.ts";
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
  readonly supportsEnrollment?: boolean;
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
        ? {
            environmentId,
            label: own.entry.target.label,
            supportsEnrollment:
              own.serverConfig.environment.capabilities.commonsEnrollment === true,
          }
        : null;
    }).pipe(
      Atom.withEquality(
        (left: MemberLinkSource | null, right: MemberLinkSource | null) =>
          left?.environmentId === right?.environmentId &&
          left?.label === right?.label &&
          left?.supportsEnrollment === right?.supportsEnrollment,
      ),
      Atom.withLabel(`member-link-source:${environmentId}`),
    ),
  );
  return {
    sourceAtom,
    enrollmentSourcesAtom: Atom.make((get) => {
      const localId = input.localIdAtom ? get(input.localIdAtom) : null;
      const ids = enabledEnvironmentIds(get(input.catalogValueAtom));
      return [...new Set(localId ? [localId, ...ids] : ids)].flatMap((id) => {
        const source = get(sourceAtom(id));
        return source?.supportsEnrollment ? [{ ...source, local: id === localId }] : [];
      });
    }),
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
  | { readonly kind: "unsupported" }
  /** The environment got another link first, and kept it. */
  | { readonly kind: "kept" }
  | { readonly kind: "failed"; readonly reason: string };

export interface MemberLinkChoice {
  readonly source: MemberLinkSource;
  readonly access: MemberLinkAccess;
  /** They were told that a link exists and agreed to replace it. */
  readonly replaces: boolean;
  readonly replaceSessionId?: PeerLinkCreateInput["replaceSessionId"];
  readonly enrollDevices?: boolean;
}

/**
 * Lets the source's agents work or read in `machine` as this person. The choice may be minutes old
 * by now, so unless it was to replace a link, one made meanwhile stays.
 */
export async function linkAsMember(
  { source, access, replaces, enrollDevices, replaceSessionId }: MemberLinkChoice,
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
          ...(enrollDevices ? { enrollDevices } : {}),
        },
      });
      return begun._tag === "Success" && begun.value.token !== undefined
        ? Result.succeed(begun.value.token)
        : Result.fail(begun);
    },
    link: async (created) => {
      const linked = await input.link({
        environmentId: source.environmentId,
        input: {
          ...created,
          ...(replaces ? {} : { keepExisting: true }),
          ...(replaceSessionId ? { replaceSessionId } : {}),
          ...(enrollDevices ? { enrollDevices } : {}),
        },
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

const HUB_LINK_WAIT_TIMEOUT_MS = 15_000;

/** Reuse a confirmed link or wait for the new commons to connect before linking. */
export function linkPersonalHubOnJoin(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly sharedId: EnvironmentId;
  readonly source: MemberLinkSource;
  readonly peopleAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerPeople | null>;
  readonly presentationAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentPresentation | null>;
  readonly readMachine: (environmentId: EnvironmentId) => LinkableMachine | undefined;
  readonly link: (choice: MemberLinkChoice, sharedId: EnvironmentId) => Promise<MemberLinkOutcome>;
  readonly heldLinks: Atom.Atom<
    AsyncResult.AsyncResult<{ readonly links: ReadonlyArray<PeerLinkSummary> }, unknown>
  >;
  readonly timeoutMs?: number;
  readonly replaceExisting?: boolean;
}): Promise<MemberLinkOutcome | null> {
  if (!input.source.supportsEnrollment || input.source.environmentId === input.sharedId)
    return Promise.resolve(null);
  return new Promise<MemberLinkOutcome | null>((resolve) => {
    let settled = false;
    let unsubLinks: (() => void) | undefined;
    let unsubPeople: (() => void) | undefined;
    let unsubPresentation: (() => void) | undefined;
    const finish = (outcome: MemberLinkOutcome | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubLinks?.();
      unsubPeople?.();
      unsubPresentation?.();
      resolve(outcome);
    };
    const tryLink = () => {
      if (settled) return;
      const people = input.registry.get(input.peopleAtom(input.sharedId));
      const presentation = input.registry.get(input.presentationAtom(input.sharedId));
      if (presentation?.connection.phase !== "connected" || presentation.serverConfig === null)
        return;
      // Each device signs in there for itself.
      if (presentation.serverConfig.environment.ownSignIn) {
        finish(null);
        return;
      }
      if (presentation.serverConfig.environment.capabilities.commonsEnrollment !== true) {
        finish({ kind: "unsupported" });
        return;
      }
      if (people === null) return;
      if (!people.shared) {
        finish(null);
        return;
      }
      let access = MEMBER_LINK_DEFAULT_ACCESS;
      let replaceSessionId: PeerLinkCreateInput["replaceSessionId"];
      if (people.links.some((link) => link.environmentId === input.source.environmentId)) {
        unsubLinks ??= input.registry.subscribe(input.heldLinks, tryLink);
        const held = input.registry.get(input.heldLinks);
        if (held._tag === "Initial" || held.waiting) return;
        if (held._tag === "Failure") {
          finish(null);
          return;
        }
        const standing = memberLinkStanding({
          sourceId: input.source.environmentId,
          sharedId: input.sharedId,
          known: people.links,
          held: held.value.links,
        });
        if (standing.kind === "linked") {
          const matching = people.links.find((link) => link.sessionId === standing.link.sessionId);
          if (standing.link.enrollDevices && matching?.enrollDevices) {
            finish({ kind: "linked" });
            return;
          }
          if (!input.replaceExisting) {
            finish({ kind: "kept" });
            return;
          }
          access = standing.link.access;
          replaceSessionId = standing.link.sessionId;
        }
      }
      const machine = input.readMachine(input.sharedId);
      if (machine === undefined || machine.urls.length === 0) return;
      settled = true;
      clearTimeout(timer);
      unsubLinks?.();
      unsubPeople?.();
      unsubPresentation?.();
      void input
        .link(
          {
            source: input.source,
            access,
            enrollDevices: true,
            replaces: replaceSessionId !== undefined,
            replaceSessionId,
          },
          input.sharedId,
        )
        .then(
          (outcome) => resolve(outcome.kind === "kept" ? null : outcome),
          () => resolve(null),
        );
    };
    // oxlint-disable-next-line effecttsgo/global-timers -- bounds waiting for a newly joined commons to finish connecting
    const timer = setTimeout(() => finish(null), input.timeoutMs ?? HUB_LINK_WAIT_TIMEOUT_MS);
    unsubPeople = input.registry.subscribe(input.peopleAtom(input.sharedId), tryLink);
    unsubPresentation = input.registry.subscribe(input.presentationAtom(input.sharedId), tryLink);
    tryLink();
  });
}
