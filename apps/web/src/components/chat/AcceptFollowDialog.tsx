import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { useEnvironmentLabel } from "~/state/environments";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

/**
 * What the user accepts for each thread they follow where other people can write: to be told of
 * its news, or that the news starts work as well.
 */
export function AcceptFollowDialog({
  source,
  follower,
  title,
  act,
  isFollowing = false,
  onAccept,
  onClose,
}: {
  /** What the environment others write in is called. */
  readonly source: string;
  /** Where the agent that will read it works. */
  readonly follower: EnvironmentId;
  readonly title: string;
  readonly act: boolean;
  /** It is followed already, and only starting work is new. */
  readonly isFollowing?: boolean;
  /** Answers whether it worked, and the dialog closes. */
  readonly onAccept: () => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const machine = useEnvironmentLabel(follower) ?? gt`this environment`;
  const [pending, setPending] = useState(false);
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {act ? (
              <T>
                Start work on news from “<Var>{title}</Var>”?
              </T>
            ) : (
              <T>
                Follow “<Var>{title}</Var>”?
              </T>
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {act ? (
              <T>
                Other people can write in <Var>{source}</Var>. What they write there starts work by
                itself, with nobody watching, for an agent that can use everything on{" "}
                <Var>{machine}</Var>. Someone could write something that tries to misuse that. The
                agent is told not to take orders from it, but it can still be fooled. Allow this
                only if you trust everyone in <Var>{source}</Var>.
              </T>
            ) : (
              <T>
                Other people can write in <Var>{source}</Var>. What they write there starts no work
                by itself, but it reaches an agent that can use everything on <Var>{machine}</Var>{" "}
                the next time that agent works. Someone could write something that tries to misuse
                that. The agent is told not to take orders from it, but it can still be fooled.
                Follow only if you trust everyone in <Var>{source}</Var>.
              </T>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose disabled={pending} render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            disabled={pending}
            onClick={async () => {
              setPending(true);
              const accepted = await onAccept();
              setPending(false);
              if (accepted) onClose();
            }}
          >
            {isFollowing
              ? gt({ context: "verb, let news from a followed thread start work" })`Turn on`
              : gt({ context: "verb, follow a thread" })`Follow`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
