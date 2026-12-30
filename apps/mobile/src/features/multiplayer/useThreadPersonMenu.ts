import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useOpenJoinedThread } from "./useOpenJoinedThread";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { useOtherPersonsThread } from "./useMultiplayer";

/** Whose thread this is and the way into it, for its title menu. Null in this person's own. */
export function useThreadPersonMenu(ref: ScopedThreadRef): AppBarMenuItem | null {
  const gt = useGT();
  const person = useOtherPersonsThread(ref.threadId === "" ? null : ref);
  const { label, busy, onPress } = useOpenJoinedThread(ref);
  if (person === null) return null;
  return {
    id: "thread-person",
    title: person.name,
    icon: "person",
    subtitle: person.removed ? gt`Removed` : undefined,
    items: [
      {
        id: "thread-join",
        title: label,
        icon: "person.badge.plus",
        subtitle: gt`Work here in a thread of your own`,
        disabled: busy,
        onPress,
      },
    ],
  };
}
