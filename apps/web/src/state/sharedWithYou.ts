import { sharedWithMe } from "@t3tools/client-runtime/state/thread-access";
import * as Atom from "effect/reactivity/Atom";

import { accessEndedAtom, invitedEnvironmentsAtom } from "./multiplayer";
import { environmentPresentations } from "./presentation";
import { environmentThreadShells } from "./threads";
import { threadWatches } from "./threadWatches";

/** What the sidebar lists under "Shared with you", newest first. */
export const sharedWithYouAtom = Atom.make((get) => {
  const invited = get(invitedEnvironmentsAtom);
  if (invited.size === 0) return [];
  const watched = get(threadWatches.rowsAtom);
  const presentations = get(environmentPresentations.presentationsAtom);
  return sharedWithMe(
    get(environmentThreadShells.quietThreadShellsAtom),
    (environmentId) => invited.has(environmentId) && !get(accessEndedAtom(environmentId)),
  ).map((thread) => ({
    ref: { environmentId: thread.environmentId, threadId: thread.id },
    thread: { title: thread.title },
    environment: presentations.get(thread.environmentId)?.entry.target.label ?? "",
    unread: watched.some(
      ({ ref, unread }) =>
        unread && ref.environmentId === thread.environmentId && ref.threadId === thread.id,
    ),
  }));
}).pipe(Atom.withLabel("web-shared-with-you"));
