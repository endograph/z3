import type { ComposerContextClipboardFragment } from "@t3tools/contracts/composerContextClipboard";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { destinationLink, type LinkDestination } from "@t3tools/shared/destinationLinks";

import { resolveThreadCurrentPullRequestLink } from "./threadPullRequests.ts";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/** Writes the link this client copies for a destination. */
export type CopyLinkWriter = (destination: LinkDestination) => string;
const hostedLink: CopyLinkWriter = (destination) => destinationLink(destination, null);

export const LINK_COPIED = msg("Link copied");
export const LINK_COPIED_NOTE = msg("Opens only for people who already have access.");

export interface ThreadReferenceCopyTarget {
  readonly kind: "pull-request" | "thread";
  /** The plain text: a PR URL, or a link to the thread. */
  readonly value: string;
  /** What a toast or palette row shows for the copy. */
  readonly description: string;
  /** T3's clipboard format, which pastes a thread back into a composer as a chip. */
  readonly fragment?: ComposerContextClipboardFragment;
  readonly clipboardTarget: string;
  readonly successTitle: string;
  /** What a confirmation adds where it has room; without one, `description`. */
  readonly successNote?: string;
  readonly failureTitle: string;
}

/**
 * A plain link to the thread, which opens for whoever can already read it. It pastes back as a
 * chip into any composer whose agent reads that thread's machine.
 */
export function threadChipCopyTarget(
  threadRef: ScopedThreadRef,
  title: string,
  link: CopyLinkWriter = hostedLink,
  resolve: M = mSource,
): ThreadReferenceCopyTarget {
  const record = threadContextRecord(threadRef, title);
  return {
    kind: "thread",
    value: link({ kind: "thread", ...threadRef }),
    description: record.title,
    fragment: { version: 1, source: { environmentId: threadRef.environmentId }, records: [record] },
    clipboardTarget: "thread",
    successTitle: resolve(LINK_COPIED),
    successNote: resolve(LINK_COPIED_NOTE),
    failureTitle: resolve(msg("Could not copy the link")),
  };
}

export function resolveThreadReferenceCopyTarget(
  input: {
    readonly threadRef: ScopedThreadRef;
    readonly title: string;
    /** Undefined means no PR panel; null means its URL is not available yet. */
    readonly openPanelPullRequestUrl?: string | null | undefined;
    readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
    readonly linkedPullRequestUrl?: string | null;
    readonly link?: CopyLinkWriter;
  },
  resolve: M = mSource,
): ThreadReferenceCopyTarget | null {
  if (input.openPanelPullRequestUrl === null) return null;
  const pullRequestUrl =
    input.openPanelPullRequestUrl ??
    resolveThreadCurrentPullRequestLink(input.pullRequests ?? [])?.url ??
    input.linkedPullRequestUrl;
  return pullRequestUrl
    ? {
        kind: "pull-request",
        value: pullRequestUrl,
        description: pullRequestUrl,
        clipboardTarget: "pull request link",
        successTitle: resolve(msg("PR link copied")),
        failureTitle: resolve(msg("Failed to copy PR link")),
      }
    : threadChipCopyTarget(input.threadRef, input.title, input.link, resolve);
}
