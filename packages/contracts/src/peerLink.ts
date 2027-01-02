import * as Schema from "effect/Schema";

import { AuthEnvironmentScope, AuthMcpClientAccess } from "./auth.ts";
import {
  AuthSessionId,
  EnvironmentId,
  ProjectId,
  GitRefName,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";

/**
 * A link from this environment to another one (the peer). This environment
 * signed in to the peer's `/mcp` as an outside agent, with a pairing code from
 * the peer, so its agents can work there. The peer enforces the access chosen
 * at linking, and revokes the link from its own Connections.
 */
export const PeerLink = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  /** Addresses the peer was linked at, tried in order. */
  urls: Schema.Array(TrimmedNonEmptyString),
  access: AuthMcpClientAccess,
  enrollDevices: Schema.optionalKey(Schema.Boolean),
  linkedAt: Schema.DateTimeUtc,
  expiresAt: Schema.DateTimeUtc,
  lastReachedAt: Schema.NullOr(Schema.DateTimeUtc),
  lastError: Schema.NullOr(Schema.String),
});
export type PeerLink = typeof PeerLink.Type;

/** Whether a link can be used now, as worked out when it is listed. */
export const PeerLinkStatus = Schema.Literals(["reachable", "unreachable", "expired"]);
export type PeerLinkStatus = typeof PeerLinkStatus.Type;

export const PeerLinkSummary = Schema.Struct({
  ...PeerLink.fields,
  status: PeerLinkStatus,
  /** The link's session at the peer, by which both sides know it is the same link. No secret. */
  sessionId: Schema.optionalKey(AuthSessionId),
});
export type PeerLinkSummary = typeof PeerLinkSummary.Type;

/**
 * A link's name only, for a client that may read threads here but not manage access: enough to
 * name and open a linked environment's threads, without its addresses, access or health.
 */
export const PeerLinkName = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
});
export type PeerLinkName = typeof PeerLinkName.Type;

export const PeerLinkCreateInput = Schema.Struct({
  /** Where the peer answers: an https, Tailscale, LAN or loopback base URL. */
  url: TrimmedNonEmptyString,
  /** More addresses for the same peer, tried after `url`. */
  alternateUrls: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  /** A pairing code from the peer (`t3 pair` there, or its Connections settings). */
  pairingCode: TrimmedNonEmptyString,
  access: AuthMcpClientAccess,
  /**
   * The environment the user means. Addresses that answer as another one are
   * skipped, and only those that answer as this one are kept.
   */
  expectedEnvironmentId: Schema.optionalKey(EnvironmentId),
  /** What the user calls that environment, to name it when it cannot be reached. */
  expectedLabel: Schema.optionalKey(TrimmedNonEmptyString),
  enrollDevices: Schema.optionalKey(Schema.Boolean),
  /** Fails with `already_linked` instead of replacing a link that has not expired. */
  keepExisting: Schema.optionalKey(Schema.Boolean),
  replaceSessionId: Schema.optionalKey(AuthSessionId),
});
export type PeerLinkCreateInput = typeof PeerLinkCreateInput.Type;

export const PeerLinkRemoveInput = Schema.Struct({ environmentId: EnvironmentId });
export type PeerLinkRemoveInput = typeof PeerLinkRemoveInput.Type;

export const PeerLinkRemoveResult = Schema.Struct({
  removed: Schema.Boolean,
  // Whether the peer ended the link's session. Older servers never ask it to.
  endedThere: Schema.optionalKey(Schema.Boolean),
});
export type PeerLinkRemoveResult = typeof PeerLinkRemoveResult.Type;

/** Why linking or calling a peer failed, in words a user can act on. */
export class PeerLinkError extends Schema.TaggedError<PeerLinkError>()("PeerLinkError", {
  reason: Schema.Literals([
    "unreachable",
    "not_a_t3_environment",
    "incompatible",
    "self",
    "pairing_rejected",
    "expired",
    "unknown_link",
    "storage",
    "disabled",
    "already_linked",
  ]),
  message: Schema.String,
  /** The environment that answered at the addresses of the one the user picked, when one did. */
  answeredAs: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

/** What went wrong with one link, as a batch reports it per machine. */
export type PeerLinkFailureKind = "unreachable" | "code_refused" | "wrong_environment" | "other";

export const peerLinkFailureKind = (
  error: Pick<PeerLinkError, "reason" | "answeredAs">,
): PeerLinkFailureKind =>
  error.answeredAs !== undefined
    ? "wrong_environment"
    : error.reason === "unreachable" || error.reason === "not_a_t3_environment"
      ? "unreachable"
      : error.reason === "pairing_rejected"
        ? "code_refused"
        : "other";

/**
 * Where an environment serves one of its threads to an environment linked to it, signed in with
 * the link's own session as on `/mcp`. The stream carries the same items the owner's thread
 * subscription does; history pages and item detail are the owner's too.
 */
const PEER_LINK_THREAD_ROUTE_PREFIX = "/api/links/thread";
export const PEER_LINK_THREAD_STREAM_ROUTE = `${PEER_LINK_THREAD_ROUTE_PREFIX}/stream`;
export const PEER_LINK_THREAD_HISTORY_ROUTE = `${PEER_LINK_THREAD_ROUTE_PREFIX}/history`;
export const PEER_LINK_THREAD_ITEM_ROUTE = `${PEER_LINK_THREAD_ROUTE_PREFIX}/item`;

/** A thread on a linked environment, as a client of this environment names it. */
export const PeerLinkThreadInput = Schema.Struct({
  /** The linked environment the thread lives in. */
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type PeerLinkThreadInput = typeof PeerLinkThreadInput.Type;

export const PeerLinkSubscribeThreadInput = Schema.Struct({
  ...PeerLinkThreadInput.fields,
  /** Omit for legacy clients, send null for a first read or the hash of a retained snapshot. */
  ifSnapshotMatches: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  ),
  /** Opt in to compact snapshots where local turn items appear once in `visibleTurnItems`. */
  acceptCompactTurnItems: Schema.optional(Schema.Boolean),
  /** Opt in to body deduplication within the initial bounded snapshot. */
  acceptDedupedBodies: Schema.optional(Schema.Boolean),
  /** Opt in to incremental `text-delta` items instead of the full text on each streaming tick. */
  acceptTextDeltas: Schema.optional(Schema.Boolean),
  /** Opt in to preview-only settled reasoning, subagent, and checkpoint bodies. */
  acceptCompactItemBodies: Schema.optional(Schema.Boolean),
});
export type PeerLinkSubscribeThreadInput = typeof PeerLinkSubscribeThreadInput.Type;

export const PeerLinkThreadHistoryInput = Schema.Struct({
  ...PeerLinkThreadInput.fields,
  /** The `historyCursor` of the snapshot or of the page before. */
  cursor: TrimmedNonEmptyString,
});
export type PeerLinkThreadHistoryInput = typeof PeerLinkThreadHistoryInput.Type;

export const PeerLinkThreadItemInput = Schema.Struct({
  ...PeerLinkThreadInput.fields,
  itemId: TurnItemId,
  /** Unused by the server; a client keys its cache on it, as for its own threads' items. */
  revision: Schema.optional(Schema.String),
});
export type PeerLinkThreadItemInput = typeof PeerLinkThreadItemInput.Type;

/** Why a linked environment's thread could not be read, with the reason in words. */
export class PeerLinkThreadReadError extends Schema.TaggedError<PeerLinkThreadReadError>()(
  "PeerLinkThreadReadError",
  {
    reason: Schema.Literals([
      /** Linked environments is off here. */
      "disabled",
      "unknown_link",
      "expired",
      /** The linked environment no longer accepts the link, or refuses the read. */
      "rejected",
      "unreachable",
      "thread_not_found",
      /** The linked environment runs a version that does not serve its threads to a link. */
      "incompatible",
    ]),
    /** What this environment calls the linked one, when it still has the link. */
    label: Schema.NullOr(Schema.String),
    message: Schema.String,
    /** Beside `rejected`: the link works again once its person signs in to that commons. */
    signInRequired: Schema.optionalKey(Schema.Boolean),
    /** The failure underneath, when the read got as far as the link or the linked environment. */
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

/** A client of this environment asks to pair with one it links to, without typing a code. */
export const PeerLinkClientPairingInput = Schema.Struct({ environmentId: EnvironmentId });
export type PeerLinkClientPairingInput = typeof PeerLinkClientPairingInput.Type;

/**
 * A client of this environment asks it for a pairing code from one it links to, to link another
 * environment there with: the linked one mints it, so the user fetches none.
 */
export const PeerLinkLinkPairingInput = Schema.Struct({
  environmentId: EnvironmentId,
  sourceEnvironmentId: Schema.optionalKey(EnvironmentId),
  /** The access the new link will have. */
  access: AuthMcpClientAccess,
});
export type PeerLinkLinkPairingInput = typeof PeerLinkLinkPairingInput.Type;

const peerLinkClientPairingTarget = {
  environmentId: EnvironmentId,
  label: Schema.String,
  /** The addresses this environment reaches the linked one at; the client tries them itself. */
  urls: Schema.Array(TrimmedNonEmptyString),
};

/**
 * A one-time pairing credential from the linked environment, or why this link cannot get one, in
 * which case the user pairs there with a code of their own.
 */
export const PeerLinkClientPairingResult = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("credential"),
    ...peerLinkClientPairingTarget,
    credential: TrimmedNonEmptyString,
    expiresAt: Schema.DateTimeUtc,
  }),
  Schema.Struct({
    type: Schema.Literal("unsupported"),
    ...peerLinkClientPairingTarget,
    reason: Schema.Literals([
      /** The link is below full access, so it may not hand out a client's access. */
      "link_access",
      /** The linked environment runs a version from before this. */
      "version",
      /** The linked environment refused: the beta is off there, or its policy forbids pairing. */
      "refused",
      /** This environment could not reach the linked one; the client still might. */
      "unreachable",
    ]),
  }),
]);
export type PeerLinkClientPairingResult = typeof PeerLinkClientPairingResult.Type;

/** What a linking environment asks of the linked one, over the link, for one of its clients. */
export const PeerLinkClientPairingRequest = Schema.Struct({
  /** The client's scopes on the linking environment. The credential never carries more. */
  scopes: Schema.Array(AuthEnvironmentScope),
  /** The client's name there, shown in Connections here. */
  clientLabel: TrimmedNonEmptyString,
  /**
   * Set when the pairing is for a link from another environment, not for the client itself: the
   * credential is then a link pairing code at this access, and `scopes` is not used.
   */
  link: Schema.optionalKey(
    Schema.Struct({
      access: AuthMcpClientAccess,
      sourceEnvironmentId: Schema.optionalKey(EnvironmentId),
    }),
  ),
});
export type PeerLinkClientPairingRequest = typeof PeerLinkClientPairingRequest.Type;

export const PeerLinkClientPairingCredential = Schema.Struct({
  credential: TrimmedNonEmptyString,
  expiresAt: Schema.DateTimeUtc,
});
export type PeerLinkClientPairingCredential = typeof PeerLinkClientPairingCredential.Type;

/**
 * The user's answer to an agent asking to link an environment. The pairing
 * code is used once to link and is never recorded; the thread learns only the
 * outcome and the access the user chose.
 */
export const PeerLinkRequestAnswerInput = Schema.Struct({
  threadId: ThreadId,
  turnItemId: TurnItemId,
  answer: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("link"),
      /** The machine the user picked, when they picked one rather than typing an address. */
      environmentId: Schema.optionalKey(EnvironmentId),
      /** What the client calls that machine. */
      label: Schema.optionalKey(TrimmedNonEmptyString),
      /** The addresses the client knows for that machine, most preferred first. */
      urls: Schema.NonEmptyArray(TrimmedNonEmptyString),
      access: AuthMcpClientAccess,
      pairingCode: TrimmedNonEmptyString,
    }),
    /** Answers with a machine this environment is already linked to, as it is. */
    Schema.Struct({ type: Schema.Literal("use-existing"), environmentId: EnvironmentId }),
    Schema.Struct({ type: Schema.Literal("decline") }),
  ]),
});
export type PeerLinkRequestAnswerInput = typeof PeerLinkRequestAnswerInput.Type;

const PEER_LINK_REQUEST_FAILURE_MESSAGES = {
  load_failed: "Could not load the link request.",
  not_found: "This link request no longer exists.",
  already_answered: "This link request was already answered.",
  record_failed: "Could not update the link request.",
} as const;

export const PeerLinkRequestFailureReason = Schema.Literals(
  Object.keys(PEER_LINK_REQUEST_FAILURE_MESSAGES) as Array<
    keyof typeof PEER_LINK_REQUEST_FAILURE_MESSAGES
  >,
);
export type PeerLinkRequestFailureReason = typeof PeerLinkRequestFailureReason.Type;

/**
 * Answering a link request failed before anything was linked. A link the
 * other environment refused is not this error: the card records it as failed.
 */
export class PeerLinkRequestError extends Schema.TaggedError<PeerLinkRequestError>()(
  "PeerLinkRequestError",
  {
    reason: PeerLinkRequestFailureReason,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return PEER_LINK_REQUEST_FAILURE_MESSAGES[this.reason];
  }
}

/**
 * Hands a thread in a linked environment to a captain of this one, or takes it back. The thread
 * stays and runs where it is.
 */
export const CaptainLinkedThreadInput = Schema.Struct({
  captainThreadId: ThreadId,
  /** The linked environment the thread lives in. */
  environmentId: EnvironmentId,
  threadId: ThreadId,
  move: Schema.Literals(["take", "give_back"]),
});
export type CaptainLinkedThreadInput = typeof CaptainLinkedThreadInput.Type;

export const CaptainLinkedThreadResult = Schema.Struct({
  /** False when the thread's environment did not confirm a give-back. The client then asks it. */
  settled: Schema.Boolean,
});
export type CaptainLinkedThreadResult = typeof CaptainLinkedThreadResult.Type;

/** Why a thread in a linked environment could not move to a captain. */
export class CaptainLinkedThreadError extends Schema.TaggedError<CaptainLinkedThreadError>()(
  "CaptainLinkedThreadError",
  {
    reason: Schema.Literals([
      /** Linking the environment, again or with full access, fixes these three. */
      "link_missing",
      "link_expired",
      "link_access",
      /** The linked environment runs a version from before this. */
      "incompatible",
      "unreachable",
      "refused",
    ]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

/**
 * Moving a thread to a linked environment failed or was refused. The message
 * says why and what to do; the move itself, when one started, records it too.
 */
export class ThreadHandoffError extends Schema.TaggedError<ThreadHandoffError>()(
  "ThreadHandoffError",
  {
    reason: Schema.Literals(["not_found", "refused", "failed", "project_required"]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export const PEER_LINK_GIT_HUBS_ROUTE = "/api/link/git/hubs";
export const PEER_LINK_GIT_HUB_MATERIALIZE_ROUTE = `${PEER_LINK_GIT_HUBS_ROUTE}/:projectId/materialize`;
export const PEER_LINK_GIT_HUB_STREAM_ROUTE = `${PEER_LINK_GIT_HUBS_ROUTE}/:projectId/stream`;
/** Absent from older commons. */
export const PEER_LINK_GIT_HUB_CHECKOUT_ROUTE = `${PEER_LINK_GIT_HUBS_ROUTE}/:projectId/checkout`;

// ProjectId alone accepts arbitrary text. Hub IDs also name a directory and a Git ref component.
export const PeerGitProjectId = ProjectId.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/));
export const isPeerGitProjectId = Schema.is(PeerGitProjectId);
export const PeerGitHubInput = Schema.Struct({
  projectId: Schema.optionalKey(PeerGitProjectId),
  canonicalRemoteUrl: Schema.optionalKey(TrimmedNonEmptyString),
  repoKey: Schema.optionalKey(TrimmedNonEmptyString),
  objectFormat: Schema.Literals(["sha1", "sha256"]),
  destinationPath: Schema.optionalKey(TrimmedNonEmptyString),
  title: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PeerGitHubInput = typeof PeerGitHubInput.Type;
export const PeerGitHubResult = Schema.Struct({
  projectId: PeerGitProjectId,
  materialized: Schema.Boolean,
});
export type PeerGitHubResult = typeof PeerGitHubResult.Type;
export const PeerGitMaterializeInput = Schema.Struct({ branch: GitRefName });
export const PeerGitCheckoutStatus = Schema.Struct({
  /** Commits on the checkout's branch that this branch on its hub lacks. Null when it has no such branch. */
  unpushedCommits: Schema.NullOr(NonNegativeInt),
});
export type PeerGitCheckoutStatus = typeof PeerGitCheckoutStatus.Type;
export const PeerGitService = Schema.Literals(["git-upload-pack", "git-receive-pack"]);
export type PeerGitService = typeof PeerGitService.Type;

const gitBridgeTarget = {
  projectId: Schema.optionalKey(ProjectId),
  linkedEnvironmentId: EnvironmentId.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/)),
  linkedProjectId: Schema.optionalKey(PeerGitProjectId),
};
export const GitBridgeSendInput = Schema.Struct({
  ...gitBridgeTarget,
  branch: Schema.optionalKey(GitRefName),
  targetBranch: Schema.optionalKey(GitRefName),
  destinationPath: Schema.optionalKey(TrimmedNonEmptyString),
  title: Schema.optionalKey(TrimmedNonEmptyString),
});
export type GitBridgeSendInput = typeof GitBridgeSendInput.Type;
export const GitBridgeReceiveInput = Schema.Struct({
  ...gitBridgeTarget,
  branch: GitRefName,
  baseRef: Schema.optionalKey(GitRefName),
});
export type GitBridgeReceiveInput = typeof GitBridgeReceiveInput.Type;
const gitBridgeResult = {
  linkedProjectId: PeerGitProjectId,
  branch: GitRefName,
  tipCommit: Schema.String,
  /** The first few of `unreceivedBranchCount`: the commons chooses how many there are. */
  unreceivedBranches: Schema.Array(Schema.String),
  unreceivedBranchCount: NonNegativeInt,
  warnings: Schema.Array(Schema.String),
};
export const GitBridgeSendResult = Schema.Struct({
  ...gitBridgeResult,
  seeded: Schema.Boolean,
});
export type GitBridgeSendResult = typeof GitBridgeSendResult.Type;
export const GitBridgeReceiveResult = Schema.Struct({
  ...gitBridgeResult,
  localRef: Schema.String,
  /** What the review leaves out because it is already here: refs, or the requested `baseRef`. */
  comparedWith: Schema.Array(Schema.String),
  mergeBase: Schema.String,
  commitCount: Schema.Number,
  commits: Schema.Array(Schema.String),
  diffstat: Schema.String,
  /** The first few of `flaggedFileCount`, with every kind of flagged file represented. */
  flaggedFiles: Schema.Array(Schema.String),
  flaggedFileCount: NonNegativeInt,
  truncated: Schema.Boolean,
  /** Beside the full review above, never instead of it. Absent on the first receive. */
  sinceLastReceive: Schema.optionalKey(
    Schema.Struct({
      previousTip: Schema.String,
      historyRewritten: Schema.Boolean,
      newCommitCount: NonNegativeInt,
      newCommits: Schema.Array(Schema.String),
      /** Commits of the previous tip that the branch no longer has. */
      droppedCommitCount: NonNegativeInt,
      diffstat: Schema.String,
    }),
  ),
  next: Schema.String,
});
export type GitBridgeReceiveResult = typeof GitBridgeReceiveResult.Type;
