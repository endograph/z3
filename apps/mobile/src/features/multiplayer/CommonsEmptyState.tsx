import { useAtomValue } from "@effect/atom-react";
import { needsPersonalSignIn } from "@t3tools/client-runtime/provider-instance-settings";
import { applyFilter } from "@t3tools/client-runtime/state/thread-workspaces";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useServerConfigs } from "../../state/entities";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { useThreadWorkspaces } from "../home/home-list-options";
import { PersonalSignInButton } from "../threads/PersonalSignInButton";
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
  const { list, filter, update } = useThreadWorkspaces();
  const providers = useServerConfigs().get(environmentId)?.providers ?? [];
  const isReady = providers.some(
    (provider) =>
      provider.enabled && provider.installed && provider.auth.status === "authenticated",
  );
  const signIns = isReady ? [] : providers.filter(needsPersonalSignIn);
  // None of them are this person's, or this would not be shown.
  const hasOthersThreads = useAtomValue(steadyNavigationThreadShellsAtom, (threads) =>
    threads.some((thread) => thread.environmentId === environmentId && thread.archivedAt === null),
  );
  return (
    <View className="items-center gap-5 px-4 py-8">
      <View className="items-center gap-2">
        <Text textRole="title" accessibilityRole="header" className="text-center font-t3-bold">
          {gt`You're in ${{ name: props.label }}`}
        </Text>
        <Text textRole="body" className="text-center leading-normal text-foreground-muted">
          {signIns.length > 0
            ? gt`To start working, sign in to your own coding agent.`
            : gt`Your own threads will be listed here.`}
        </Text>
      </View>
      {signIns.length > 0 ? (
        <View className="flex-row flex-wrap justify-center gap-2">
          {signIns.map((provider) => (
            <PersonalSignInButton
              key={provider.instanceId}
              environmentId={environmentId}
              provider={provider}
            />
          ))}
        </View>
      ) : isReady ? (
        <Button tone="primary" label={gt`New thread`} onPress={props.onStartNewTask} />
      ) : null}
      {hasOthersThreads ? (
        <View className="items-center">
          <Button
            tone="text"
            label={gt`See everyone's threads`}
            onPress={() => void update(applyFilter(list, { ...filter, users: [] }))}
          />
        </View>
      ) : null}
    </View>
  );
}
