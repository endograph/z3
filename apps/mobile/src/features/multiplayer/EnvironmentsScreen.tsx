import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  createEnvironmentPageAtoms,
  filterEnvironmentRows,
} from "@t3tools/client-runtime/state/environment-page";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { LegendList } from "@legendapp/list/react-native";
import { ScrollView, TextInput, View } from "react-native";

import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { useEnvironments } from "../../state/environments";
import { environmentThreadShells, multiplayerEnvironment } from "../../state/threads";
import { environmentProjects } from "../../state/projects";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useNowMinuteMs } from "../../lib/clock";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { useThreadRowLayout } from "../threads/thread-row-layout";
import { useThreadRowProviderInstanceResolver } from "../threads/thread-provider-instance";
import { useOpenThreadPullRequests } from "../threads/use-open-thread-pull-requests";
import { ThreadListRow, browseThreadRowProps } from "../threads/thread-list-items";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useOwn } from "../../state/invitations";

const rowsFor = createEnvironmentPageAtoms({
  multiplayerAtom: multiplayerEnvironment.stateAtom,
  graphAtom: multiplayerEnvironment.follows.graphAtom,
  shells: environmentThreadShells,
});

function EnvironmentThreads({ id }: { readonly id: EnvironmentId }) {
  const gt = useGT();
  const rows = useAtomValue(rowsFor(id));
  const m = useMessages();
  const select = useSelectWorkspaceDetail();
  const openPullRequests = useOpenThreadPullRequests();
  const layout = useThreadRowLayout();
  const labels = useSavedEnvironmentLabels();
  const { providersByEnvironmentId, machineByEnvironmentId } = useAtomValue(
    threadListEnvironmentsAtom,
  );
  const resolveProvider = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const projects = new Map(
    useAtomValue(environmentProjects.projectsAtom)
      .filter((p) => p.environmentId === id)
      .map((p) => [p.id, p]),
  );
  const now = useNowMinuteMs();
  const [query, setQuery] = useState("");
  const shown = filterEnvironmentRows(rows, query);
  return (
    <View className="flex-1">
      <View className="mx-4 mb-2 flex-row items-center gap-2 rounded-xl bg-card-alt px-3">
        <SymbolView name="magnifyingglass" size={16} tintColorClassName="accent-foreground-muted" />
        <TextInput
          className="min-h-11 flex-1 text-base text-foreground"
          accessibilityLabel={gt`Search threads`}
          placeholder={gt`Search threads`}
          clearButtonMode="while-editing"
          autoCorrect={false}
          value={query}
          onChangeText={setQuery}
        />
      </View>
      <LegendList
        recycleItems={false}
        renderScrollComponent={NativeScrollView}
        data={shown}
        keyExtractor={(row) => row.thread.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 120 }}
        renderItem={({ item: { thread }, index }) => {
          const project = projects.get(thread.projectId) ?? null;
          return (
            <ThreadListRow
              {...browseThreadRowProps}
              thread={thread}
              variant="card"
              pinned={thread.pinnedAt != null}
              wokeAt={null}
              timeLabel={formatCompactRelativeTime(
                resolveThreadActivityTimestamp(thread) ?? thread.createdAt,
                m,
                now,
              )}
              snoozePresetMinute={undefined}
              resolvedSnoozePresets={undefined}
              project={project}
              projectDisplayName={project?.title ?? null}
              projectIconFallbacks={undefined}
              providers={providersByEnvironmentId.get(id)}
              providerInstance={resolveProvider(thread)}
              environmentLabel={labels.size > 1 ? (labels.get(id) ?? null) : null}
              environmentMachine={machineByEnvironmentId.get(id)}
              rowLayout={layout}
              showTrailingDivider={index < shown.length - 1}
              onOpenThreadPullRequests={openPullRequests}
              onSelectThread={(selected) =>
                select({
                  name: "Thread",
                  params: { environmentId: selected.environmentId, threadId: selected.id },
                })
              }
            />
          );
        }}
        ListEmptyComponent={
          <AppText className="py-8 text-center text-foreground-muted">
            {query.trim() ? gt`No results` : gt`No threads yet`}
          </AppText>
        }
      />
    </View>
  );
}

export function EnvironmentsScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const { environments: all } = useEnvironments();
  const environments = [...useOwn(all)].sort(
    (a, b) =>
      Number(b.connection.phase === "connected") - Number(a.connection.phase === "connected"),
  );
  const paddingTop = useContentTopInset();
  const [selected, setSelected] = useState<EnvironmentId>();
  const active = environments.find((e) => e.environmentId === selected) ?? environments[0];
  return (
    <View className="flex-1" style={{ paddingTop }}>
      <View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="gap-2 px-4 py-3"
        >
          {environments.map(({ environmentId, label, connection }) => (
            <Chip
              key={environmentId}
              label={label}
              icon={connection.phase === "connected" ? "server.rack" : "wifi.slash"}
              selected={active?.environmentId === environmentId}
              onPress={() => setSelected(environmentId)}
            />
          ))}
          <Chip
            label={gt`Add environment`}
            icon="plus"
            onPress={() => navigation.navigate("ConnectionsNew")}
          />
        </ScrollView>
      </View>
      {active ? <EnvironmentThreads key={active.environmentId} id={active.environmentId} /> : null}
    </View>
  );
}
