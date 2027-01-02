import { useAtomMount } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { createThreadVisitTracker } from "@t3tools/client-runtime/state/thread-visits";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { use } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useThreadHtmlPreviewTheme } from "../../hooks/useHtmlRenderTheme";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useUiStateStore } from "../../uiStateStore";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { threadWatches } from "~/state/threadWatches";
import { threadOpens } from "~/state/threadOpens";
import { HiddenThreadContext } from "./backgroundThread";

// A thread pop-out is viewed through its own window, so each window has its own tracker.
const threadVisitTrackers = new WeakMap<Window, ReturnType<typeof makeTrackers>>();

// A scheduled wake can take effect without a newer server update, so the
// tracker is told when one does and can clear Woke at once.
const wakeAwareVisitShell = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get) => {
    const shell = get(environmentThreadShells.threadShellAtom(ref));
    if (shell === null) return null;
    const nowMs = Date.now();
    const wokeAt = threadWokeAt(shell, { now: new Date(nowMs).toISOString() });
    const wakeAtMs = shell.snoozedUntil == null ? NaN : Date.parse(shell.snoozedUntil);
    if (wokeAt === null && wakeAtMs > nowMs) {
      const timer = setTimeout(
        () => get.refreshSelf(),
        Math.min(wakeAtMs - nowMs + 50, 2_147_483_647),
      );
      get.addFinalizer(() => clearTimeout(timer));
    }
    // What others said can be newer than this thread's own last update, and seeing it counts too.
    const seenAt = [wokeAt, shell.followedActivityAt].reduce<string | null>(
      (latest, at) => (at != null && (latest === null || at > latest) ? at : latest),
      null,
    );
    return { ...shell, wokeAt: seenAt };
  }).pipe(Atom.withLabel(`web-thread-visit-shell:${key}`));
});

function makeTrackers(view: Window) {
  const isViewed = () => {
    const activity = getDocumentActivity(view);
    return activity.visible && activity.focused;
  };
  const viewingAtom = Atom.make((get) => {
    get.addFinalizer(subscribeDocumentActivity(() => get.setSelf(isViewed()), view));
    return isViewed();
  }).pipe(Atom.withLabel("document-viewed"));
  const tracker = createThreadVisitTracker({
    threadOpens,
    threadShellAtom: (ref) => wakeAwareVisitShell(threadKey(ref)),
    sessionGenerationAtom: environmentCatalog.sessionGenerationAtom,
    visit: threadEnvironment.visit,
    markSeenOffline: environmentShell.markSeenOffline,
    markLocalVisit: (ref, visitedAt) =>
      useUiStateStore.getState().markThreadVisited(scopedThreadKey(ref), visitedAt),
    viewingAtom,
  });
  return { visit: tracker, watch: threadWatches.createReader(viewingAtom) };
}

function threadVisitTrackerFor(view: Window) {
  const existing = threadVisitTrackers.get(view);
  if (existing) return existing;
  const tracker = makeTrackers(view);
  threadVisitTrackers.set(view, tracker);
  return tracker;
}

// The visit watermark is the one part of the chat view that follows the
// shell's updatedAt, which ticks while a run streams. The tracker subscribes to
// it outside React, so ChatView keeps reading the quiet shell.
export function ThreadVisitWatermark(props: { readonly threadRef: ScopedThreadRef }) {
  const trackers = threadVisitTrackerFor(useOwnerWindow());
  useAtomMount(trackers.visit(props.threadRef));
  useAtomMount(trackers.watch(use(HiddenThreadContext) ? null : props.threadRef));
  useThreadHtmlPreviewTheme(props.threadRef);
  return null;
}
