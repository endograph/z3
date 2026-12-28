import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { Button } from "../ui/button";
import { MultiplayerItemRow } from "./MultiplayerItemRow";

/** For the agent, so it stays English. The person reads and changes it before sending. */
const SETUP_PROMPT = `Help me set up a T3 Code commons: a separate machine that I share with people I invite. Call t3_sharing_read for how to prepare it, and first ask me where it should run and which projects it needs.`;

export function SetUpSharedMachine() {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <MultiplayerItemRow
      title={gt`Work with other people`}
      description={gt`A commons is a separate machine you share with people you invite. What you have here stays yours alone.`}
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
