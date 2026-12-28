import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { myThreadsOnlyAtom } from "./useMultiplayer";

/** Chooses between this person's threads and everything in the shared environments. */
export function ThreadsOfInterestToggle() {
  const gt = useGT();
  const mineOnly = useAtomValue(myThreadsOnlyAtom);
  const setMineOnly = useAtomSet(myThreadsOnlyAtom);
  return (
    <View accessibilityLabel={gt`Threads to show`} className="px-4 pt-1 pb-2">
      <SegmentedControl
        size="compact"
        options={[
          { value: "mine", label: gt`My threads` },
          { value: "all", label: gt`All threads` },
        ]}
        selected={mineOnly ? "mine" : "all"}
        onSelect={(value) => setMineOnly(value === "mine")}
      />
    </View>
  );
}
