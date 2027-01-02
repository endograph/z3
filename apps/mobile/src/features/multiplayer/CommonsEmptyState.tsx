import { useAtomValue } from "@effect/atom-react";
import { youAreIn } from "@t3tools/client-runtime/member-join";
import { ownAgents } from "@t3tools/client-runtime/provider-instance-settings";
import { applyFilter } from "@t3tools/client-runtime/state/thread-workspaces";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import * as Atom from "effect/reactivity/Atom";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { environmentShell } from "../../state/shell";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { useThreadWorkspaces } from "../home/home-list-options";
import { PersonalSignInButton } from "../threads/PersonalSignInButton";
import { sharedEnvironmentsAtom } from "./useMultiplayer";

const NO_COMMONS = Atom.make(null);

/**
 * The commons an empty list of one's own threads is about, when it is about only one. It waits for
 * that one's threads, not for other machines the app is still trying to reach.
 */
export function useEmptyCommons(
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>,
) {
  const { filter } = useThreadWorkspaces();
  const shared = useAtomValue(sharedEnvironmentsAtom);
  const listed = filter.environments.length
    ? environments.filter((entry) => filter.environments.includes(entry.environmentId))
    : environments;
  const only = listed.length === 1 ? listed[0]! : null;
  const commons =
    only !== null &&
    shared.has(only.environmentId) &&
    !filter.or?.length &&
    filter.projects.length === 0 &&
    filter.users.length === 1 &&
    filter.users[0] === "me"
      ? only
      : null;
  const status = useAtomValue(
    commons === null ? NO_COMMONS : environmentShell.statusAtom(commons.environmentId),
  );
  return status === "live" ? commons : null;
}

/** What someone new to a commons sees where their own threads will be. */
export function CommonsEmptyState(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly onStartNewTask: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props;
  const { list, filter, update } = useThreadWorkspaces();
  const providers = useServerConfigs().get(environmentId)?.providers ?? [];
  const { isReady, signIns, additions, note } = ownAgents(
    providers,
    useEnvironmentScope(environmentId, AuthProvidersManageScope),
  );
  // None of them are this person's, or this would not be shown.
  const hasOthersThreads = useAtomValue(steadyNavigationThreadShellsAtom, (threads) =>
    threads.some((thread) => thread.environmentId === environmentId && thread.archivedAt === null),
  );
  return (
    <View className="items-center gap-5 px-4 py-8">
      <View className="items-center gap-2">
        <Text textRole="title" accessibilityRole="header" className="text-center font-t3-bold">
          {m(youAreIn(props.label))}
        </Text>
        <Text textRole="body" className="text-center leading-normal text-foreground-muted">
          {m(note)}
        </Text>
      </View>
      {signIns.length > 0 || additions.length > 0 ? (
        <View className="flex-row flex-wrap justify-center gap-2">
          {signIns.map((provider) => (
            <PersonalSignInButton
              key={provider.instanceId}
              environmentId={environmentId}
              provider={provider}
            />
          ))}
          {additions.map((provider) => (
            <PersonalSignInButton
              key={provider.instanceId}
              environmentId={environmentId}
              provider={provider}
              isMissing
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
