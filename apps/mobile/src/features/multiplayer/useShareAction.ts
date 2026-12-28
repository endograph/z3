import { useNavigation } from "@react-navigation/native";
import { openedCount } from "@t3tools/client-runtime/state/thread-access";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, useGT } from "gt-react-native";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import { useThreadPeople } from "../../state/threadSharing";

/** Beside the title of a shared thread: how many people can open it, and who. */
export function useShareAction(threadRef: ScopedThreadRef | null): AppBarAction | null {
  const gt = useGT();
  const navigation = useNavigation();
  const { commons, people } = useThreadPeople(threadRef);
  if (threadRef === null || (commons === null && people.length === 0)) return null;
  const count = openedCount(people, commons?.people.me);
  return {
    accessibilityLabel:
      count === 0
        ? gt`Nobody else can open this thread yet`
        : gt`${plural(
            { count },
            {
              one: part`${{ count }} other person can open this thread`,
              other: part`${{ count }} other people can open this thread`,
            },
          )}`,
    icon: "person.2",
    count,
    onPress: () => navigation.navigate("ShareThread", threadRef),
  };
}
