import { useAtomValue } from "@effect/atom-react";
import { memberThreadOf, otherMemberOf } from "@t3tools/client-runtime/state/multiplayer";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { useThreadShell } from "~/state/entities";
import { useMultiplayer, useOtherPersonsThread } from "~/state/multiplayer";
import { followThreadDialog, useSetFollow, useThreadFollows } from "~/state/threadFollows";
import { DialogWindow } from "../DialogWindow";
import { ThreadLinkPicker } from "../ThreadLinkPicker";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export function FollowThreadDialogHost() {
  const request = useAtomValue(followThreadDialog.atom);
  if (request === null) return null;
  const close = () => followThreadDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <FollowThreadDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

function FollowThreadDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const state = useMultiplayer(environmentId);
  const isOthers = useOtherPersonsThread(threadRef) !== null;
  const title = useThreadShell(threadRef)?.title;
  const follows = useThreadFollows(threadRef);
  const setFollow = useSetFollow(environmentId);
  const [direction, setDirection] = useState<"follows" | "followed">("follows");
  const [pending, setPending] = useState(false);
  // Only its person decides what a thread follows, so someone else's can just be followed.
  const picksSource = direction === "follows" && !isOthers;
  const linked = (picksSource ? follows?.sources : follows?.followers) ?? [];

  const pick = async (other: ThreadId) => {
    setPending(true);
    const done = await setFollow(
      picksSource
        ? { threadId, sourceThreadId: other }
        : { threadId: other, sourceThreadId: threadId },
      true,
    );
    setPending(false);
    if (done) onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isOthers ? (
              <T>
                Follow “<Var>{title}</Var>”
              </T>
            ) : (
              <T>Follow a thread</T>
            )}
          </DialogTitle>
          <DialogDescription>
            {picksSource ? (
              <T>
                This thread’s agent reads what is asked and answered in the thread you pick, each
                time it starts to work. It never starts by itself.
              </T>
            ) : (
              <T>
                The agent of the thread you pick reads what is asked and answered here, each time it
                starts to work. It never starts by itself.
              </T>
            )}
          </DialogDescription>
          {isOthers ? null : (
            <ToggleGroup
              aria-label={gt`Which thread follows`}
              className="mt-2 w-full *:flex-1"
              value={[direction]}
              onValueChange={([next]) => {
                if (next === "follows" || next === "followed") setDirection(next);
              }}
            >
              <Toggle value="follows">
                <T>This thread follows</T>
              </Toggle>
              <Toggle value="followed">
                <T>This thread is followed by</T>
              </Toggle>
            </ToggleGroup>
          )}
        </DialogHeader>
        <ThreadLinkPicker
          key={direction}
          environmentId={environmentId}
          pending={pending}
          linkedLabel={gt({ context: "marks a thread that is followed already" })`Following`}
          canPick={(thread) =>
            thread.id !== threadId &&
            (picksSource ||
              state === null ||
              memberThreadOf(state, thread.id).memberId === state.people.me)
          }
          personOf={(thread) => otherMemberOf(state, thread.id)?.name}
          isLinked={(thread) => linked.includes(thread.id)}
          onSelect={(other) => void pick(other)}
        />
      </DialogPopup>
    </Dialog>
  );
}
