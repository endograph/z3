import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { useThreadWorkspaces } from "../home/home-list-options";
import { sharedEnvironmentsAtom } from "./useMultiplayer";

/** The commons an empty list of one's own threads is about, when it is about only one. */
export function useEmptyCommons(
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>,
) {
  const { filter } = useThreadWorkspaces();
  const shared = useAtomValue(sharedEnvironmentsAtom);
  if (filter.or?.length) return null;
  const listed = filter.environments.length
    ? environments.filter((entry) => filter.environments.includes(entry.environmentId))
    : environments;
  const only = listed.length === 1 ? listed[0]! : null;
  return only !== null &&
    shared.has(only.environmentId) &&
    filter.projects.length === 0 &&
    filter.users.length === 1 &&
    filter.users[0] === "me"
    ? only
    : null;
}

/** What someone new to a commons sees where their own threads will be. */
export function CommonsEmptyState(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly onStartNewTask: () => void;
}) {
  const gt = useGT();
  const { environmentId } = props;
  return (
    <View className="items-center gap-5 px-4 py-8">
      <View className="items-center gap-2">
        <Text textRole="title" accessibilityRole="header" className="text-center font-t3-bold">
          {gt`You're in ${{ name: props.label }}`}
        </Text>
      </View>
    </View>
  );
}
