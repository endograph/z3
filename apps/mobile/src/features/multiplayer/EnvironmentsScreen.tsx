import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  createEnvironmentPageAtoms,
  filterEnvironmentRows,
  type EnvironmentPageRow,
} from "@t3tools/client-runtime/state/environment-page";
import { watchingLabel } from "@t3tools/client-runtime/state/thread-watches";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { Pressable, ScrollView, TextInput, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { useEnvironments } from "../../state/environments";
import { environmentThreadShells, multiplayerEnvironment } from "../../state/threads";
import { threadWatches } from "../../state/threadWatches";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useOwn } from "../../state/invitations";

const rowsFor = createEnvironmentPageAtoms({
  multiplayerAtom: multiplayerEnvironment.stateAtom,
  graphAtom: multiplayerEnvironment.follows.graphAtom,
  shells: environmentThreadShells,
});

function ThreadRow({ row }: { readonly row: EnvironmentPageRow }) {
  const gt = useGT();
  const m = useMessages();
  const select = useSelectWorkspaceDetail();
  const { thread, member, mine } = row;
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const watch = useAtomValue(threadWatches.indicator(ref));
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => select({ name: "Thread", params: ref })}
      className="flex-row items-center gap-3 py-3 active:opacity-60"
    >
      <SymbolView
        name={watch ? "eye" : mine ? "text.bubble" : "person.2"}
        size={18}
        tintColorClassName={watch === "unread" ? "accent-primary" : "accent-foreground-muted"}
      />
      <View className="flex-1 gap-1">
        <AppText numberOfLines={1} className="font-t3-medium text-base text-foreground">
          {thread.title}
        </AppText>
        <AppText numberOfLines={1} className="text-sm text-foreground-muted">
          {[member?.name, watch ? m(watchingLabel) : !mine ? gt`Read only` : null, thread.branch]
            .filter(Boolean)
            .join(" · ")}
        </AppText>
      </View>
      <SymbolView name="chevron.right" size={13} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

function EnvironmentThreads({ id }: { readonly id: EnvironmentId }) {
  const gt = useGT();
  const rows = useAtomValue(rowsFor(id));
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
        recycleItems
        renderScrollComponent={NativeScrollView}
        data={shown}
        keyExtractor={(row) => row.thread.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 120 }}
        renderItem={({ item }) => <ThreadRow row={item} />}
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
