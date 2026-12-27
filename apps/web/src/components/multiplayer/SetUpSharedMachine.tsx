import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { Button } from "../ui/button";
import { MultiplayerItemRow } from "./MultiplayerItemRow";

/** For the agent, so it stays English. The person reads and changes it before sending. */
const SETUP_PROMPT = `Help me set up a Linux machine that several people share in one T3 Code environment. The environment you run in stays mine alone.

First ask me where the machine should run, who takes part and which projects they need. t3_sharing_read says how to prepare it. Then use t3_sharing_request, so that I can share it and invite people from this thread.`;

/** Starts the preparation of another machine in a thread of its own; nothing here moves. */
export function SetUpSharedMachine() {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <MultiplayerItemRow
      title={gt`Use another machine`}
      description={gt`Your agent prepares a Linux machine for all of you. What you have here stays here.`}
    >
      <Button
        size="xs"
        variant="outline"
        onClick={() => void navigate({ href: `/new?prompt=${encodeURIComponent(SETUP_PROMPT)}` })}
      >
        <T>Set up with an agent</T>
      </Button>
    </MultiplayerItemRow>
  );
}
