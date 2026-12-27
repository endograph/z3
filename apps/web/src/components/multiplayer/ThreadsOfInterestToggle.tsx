import { useAtom } from "@effect/atom-react";
import { T, useGT } from "gt-react";

import { myThreadsOnlyAtom, useHasSharedEnvironment } from "~/state/multiplayer";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

/** Chooses between joined conversations and everything in the shared environments. */
export function ThreadsOfInterestToggle() {
  const gt = useGT();
  const shared = useHasSharedEnvironment();
  const [mineOnly, setMineOnly] = useAtom(myThreadsOnlyAtom);
  if (!shared) return null;
  return (
    <div className="mt-1 px-2">
      <ToggleGroup
        aria-label={gt`Threads to show`}
        value={[mineOnly ? "mine" : "all"]}
        onValueChange={(value) => {
          if (value[0] !== undefined) setMineOnly(value[0] === "mine");
        }}
      >
        <Toggle value="mine">
          <T>My threads</T>
        </Toggle>
        <Toggle value="all">
          <T>All threads</T>
        </Toggle>
      </ToggleGroup>
    </div>
  );
}
