import type { ComponentProps } from "react";
import { View } from "react-native";
import { filterOwnTasks } from "@t3tools/client-runtime/state/thread-workspaces";
import { useThreadsOfInterest } from "../multiplayer/useMultiplayer";
import { useThreadWorkspaces } from "./home-list-options";
import { HomeScreen as WorkspaceThreadList } from "./HomeScreen";

type HomeScreenProps = ComponentProps<typeof WorkspaceThreadList>;

export function HomeScreen(
  input: Omit<
    HomeScreenProps,
    "filter" | "selectedEnvironmentId" | "selectedProjectKey" | "botCandidates"
  >,
) {
  const { filter, list } = useThreadWorkspaces();
  const rows = useThreadsOfInterest(input.threads, filter);
  const props: HomeScreenProps = {
    ...input,
    ...rows,
    filter,
    selectedEnvironmentId: list.environmentId,
    selectedProjectKey: list.projectKey,
    pendingTasks: filterOwnTasks(filter, input.pendingTasks),
  };
  return (
    <View className="flex-1 overflow-hidden">
      <WorkspaceThreadList {...props} />
    </View>
  );
}
