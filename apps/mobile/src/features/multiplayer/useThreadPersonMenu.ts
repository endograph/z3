import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useState } from "react";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { useJoinThread, useOtherPersonsThread } from "./useMultiplayer";

/** Whose thread this is and the way into it, for its title menu. Null in this person's own. */
export function useThreadPersonMenu(ref: ScopedThreadRef): AppBarMenuItem | null {
  const gt = useGT();
  const person = useOtherPersonsThread(ref.threadId === "" ? null : ref);
  const join = useJoinThread(ref);
  const [busy, setBusy] = useState(false);
  if (person === null) return null;
  return {
    id: "thread-person",
    title: person.name,
    icon: "person",
    subtitle: person.removed ? gt`Removed` : undefined,
    items: [
      {
        id: "thread-join",
        title: gt({ context: "verb, take part in this thread" })`Join`,
        icon: "person.badge.plus",
        subtitle: gt`Work here in a thread of your own`,
        disabled: busy,
        onPress: () => {
          setBusy(true);
          void join().then(() => setBusy(false));
        },
      },
    ],
  };
}
