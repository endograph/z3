import { LINK_COPIED, LINK_COPIED_NOTE } from "@t3tools/client-runtime/thread-reference";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { getMessages, msg } from "gt-react";

import { writeCopyLink } from "../state/copyLinks";
import { copyActiveReference } from "./copyThreadReference";

/** Copies the plain link to an environment's page, which grants nothing. */
export async function copyEnvironmentLink(environmentId: EnvironmentId): Promise<void> {
  const m = await getMessages();
  const value = writeCopyLink({ kind: "environment", environmentId });
  await copyActiveReference(
    {
      value,
      description: value,
      clipboardTarget: {
        target: "environment link",
        unavailableMessage: msg("Could not copy the link"),
        failureMessage: msg("Could not copy the link"),
      },
      successTitle: m(LINK_COPIED),
      successNote: m(LINK_COPIED_NOTE),
      failureTitle: m(msg("Could not copy the link")),
    },
    { notifySuccess: true },
  );
}
