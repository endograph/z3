import { LINK_COPIED, LINK_COPIED_NOTE } from "@t3tools/client-runtime/thread-reference";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { type M, msg } from "gt-react-native";

import { appAtomRegistry } from "../state/atom-registry";
import { writeCopyLink } from "../state/copyLinks";
import { tryCopyTextWithHaptic } from "./copyTextWithHaptic";

export interface CopyFeedback {
  readonly phase: "success" | "error";
  readonly label: string;
  readonly description: string;
  /** The description gets its own lines instead of being cut to one. */
  readonly wraps?: boolean;
}

const COPY_FEEDBACK_DISMISS_MS = 3_000;
let timer: ReturnType<typeof setTimeout> | undefined;

/** What was just copied, shown over the app for a moment. */
export const copyFeedbackAtom = Atom.make<CopyFeedback | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-copy-feedback"),
);

export function dismissCopyFeedback(): void {
  clearTimeout(timer);
  appAtomRegistry.set(copyFeedbackAtom, null);
}

export function showCopyFeedback(feedback: CopyFeedback): void {
  clearTimeout(timer);
  appAtomRegistry.set(copyFeedbackAtom, feedback);
  timer = setTimeout(dismissCopyFeedback, COPY_FEEDBACK_DISMISS_MS);
}

/** Says that a plain link was copied and whom it opens for, or that it was not. */
export function showLinkCopied(didCopy: boolean, m: M): void {
  showCopyFeedback(
    didCopy
      ? {
          phase: "success",
          label: m(LINK_COPIED),
          description: m(LINK_COPIED_NOTE),
          wraps: true,
        }
      : {
          phase: "error",
          label: m(msg("Could not copy the link")),
          description: m(msg("Try again.")),
        },
  );
}

export async function copyEnvironmentLink(environmentId: EnvironmentId, m: M): Promise<void> {
  const link = writeCopyLink({ kind: "environment", environmentId });
  showLinkCopied(await tryCopyTextWithHaptic(link, { target: "environment-link" }), m);
}
