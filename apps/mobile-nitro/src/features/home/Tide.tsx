import { useAtomValue } from "@effect/atom-react";
import { partitionBotThreads, sortBotThreads } from "@t3tools/client-runtime/state/bots";
import {
  edgeOpenAfterPull,
  resolveEdgeTarget,
  resolveReleasedEdgeTarget,
  type EdgeTarget,
} from "@t3tools/client-runtime/state/edge-geometry";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  selectActivityThreads,
  resolveBotStatusDot,
  extractInstantThreadPreview,
  isNeedsYouStatus,
  type BotStatusDot,
} from "@t3tools/client-runtime/state/thread-activity";
import { activeFilter, workspaceRows } from "@t3tools/client-runtime/state/thread-workspaces";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { msg } from "gt-i18n";
import { useMemo, useState, useEffect } from "react";
import {
  GestureRecognizerState,
  PanGestureRecognizer,
  TapGestureRecognizer,
  List,
  ListDataSource,
  type ListRenderers,
  View,
  Text,
} from "nitro-ui-renderer";
import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { useMessages } from "../../i18n/messages.ts";
import { openAppLink, openWorkspaces } from "../../navigation/rootNavigation.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { threadListEnvironmentsAtom, useThreadListNow } from "../../state/threadList.ts";
import { environmentProjects, navigationShells } from "../../state/threads.ts";
import { threadWatches } from "../../state/threadWatches.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ThreadFace } from "../../ui/ThreadFace.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { useScreenSize } from "../thread/embedWidth.ts";
import { botOrder } from "./botOrder.ts";
import { sharedPeople } from "./WorkspacesScreen.tsx";

const summarize = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:thread:summarize-status",
  tag: WS_METHODS.threadSummarizeStatus,
});
type Rows = {
  thread: { thread: EnvironmentThreadShell; status: BotStatusDot | null; close: () => void };
};
const renderers: ListRenderers<Rows> = {
  thread: ({ item }) => (
    <ActivityRow
      key={JSON.stringify([item.key, item.data.thread.source.latestVisibleMessage?.id])}
      {...item.data}
    />
  ),
};

function ActivityRow({ thread, status, close }: Rows["thread"]) {
  const theme = useTheme();
  const project = useAtomValue(environmentProjects.projectsAtom, (projects) =>
    projects.find((p) => p.environmentId === thread.environmentId && p.id === thread.projectId),
  );
  const [summary, setSummary] = useState<string | null>(null);
  const { environmentId, id: threadId } = thread;
  useEffect(() => {
    let live = true;
    const request = (cacheOnly: boolean) =>
      runAtomCommand(
        appAtomRegistry,
        summarize,
        { environmentId, input: { threadId, cacheOnly } },
        { reportFailure: false },
      );
    void (async () => {
      let result = await request(true);
      if (live && result._tag === "Success" && result.value.needsGeneration)
        result = await request(false);
      if (live && result._tag === "Success") {
        const value = result.value;
        setSummary(
          (status === "working" ? null : value.finalResponseSummary) ??
            value.recentSummary ??
            value.summary,
        );
      }
    })();
    return () => {
      live = false;
    };
  }, [environmentId, threadId, status]);
  const preview = summary || extractInstantThreadPreview(thread);
  return (
    <Pressable
      layout={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 12 }}
      onPress={() => {
        close();
        openAppLink({ kind: "thread", environmentId, threadId });
      }}
    >
      <ThreadFace thread={thread} project={project} size={32} />
      <View layout={{ flex: 1, gap: 3 }}>
        <Text fontSize={15} color={theme.foreground} fontWeight="medium" numberOfLines={1}>
          {thread.title}
        </Text>
        {preview ? (
          <Text fontSize={13} color={theme.muted} numberOfLines={2}>
            {preview}
          </Text>
        ) : null}
      </View>
      {status ? (
        <Icon
          name={
            isNeedsYouStatus(status)
              ? "exclamationmark.circle.fill"
              : status === "waiting"
                ? "clock"
                : status === "unread"
                  ? "circle.fill"
                  : "bolt.fill"
          }
          size={14}
          color={isNeedsYouStatus(status) ? theme.danger : theme.primaryText}
        />
      ) : null}
    </Pressable>
  );
}

function ActivityList({
  threads,
  close,
}: {
  threads: readonly EnvironmentThreadShell[];
  close: () => void;
}) {
  const [rows] = useState(() => new ListDataSource<Rows>());
  useEffect(() => {
    rows.replaceData(
      threads.map((thread) => ({
        type: "thread",
        key: JSON.stringify([thread.environmentId, thread.id]),
        data: { thread, status: resolveBotStatusDot(thread), close },
      })),
    );
  }, [threads, rows, close]);
  return (
    <List dataSource={rows} renderers={renderers} estimatedItemSize={74} layout={{ flex: 1 }} />
  );
}

export function Tide() {
  const theme = useTheme();
  const m = useMessages();
  const { height } = useScreenSize();
  const insets = useSafeArea("left", "right");
  const [panel, setPanel] = useState<"attention" | "bots" | null>(null);
  const shells = useAtomValue(navigationShells);
  const watched = useAtomValue(threadWatches.rowsAtom);
  const shared = useAtomValue(sharedPeople);
  const filters = useAtomValue(preferencesAtom, (p) => p.threadListFilters);
  const data = useMemo(
    () => workspaceRows(activeFilter(filters), shells, shared, watched),
    [filters, shells, shared, watched],
  );
  const now = useThreadListNow(data.threads);
  const environments = useAtomValue(threadListEnvironmentsAtom);
  const activity = useMemo(
    () =>
      selectActivityThreads({
        threads: data.threads,
        now,
        environmentId: null,
        settlementEnvironmentIds: environments.settlementEnvironmentIds,
        snoozeEnvironmentIds: environments.snoozeEnvironmentIds,
      }),
    [data, now, environments],
  );
  const botOrderKeyOf = useAtomValue(botOrder.orderKeyOfAtom);
  const bots = useMemo(
    () =>
      sortBotThreads(
        partitionBotThreads({ ...data, now, environmentId: null }).bots,
        Date.parse(now),
        botOrderKeyOf,
      ),
    [data, now, botOrderKeyOf],
  );
  const waiting = activity.statuses.filter(isNeedsYouStatus).length;
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => setPanel("attention");
    const pan = new PanGestureRecognizer();
    let current: EdgeTarget = "attention";
    pan.onPan = (gesture, view) => {
      if (gesture.state === GestureRecognizerState.Began) current = "attention";
      const { x: dx, y: dy } = gesture.translation(view);
      const travel = { current, dx, dy, roomAbove: height / 2, roomBelow: height / 2 };
      current = resolveEdgeTarget(travel);
      if (gesture.state !== GestureRecognizerState.Ended) return;
      const speed = gesture.velocity(view);
      const vx = speed.x / 1000,
        vy = speed.y / 1000;
      const target = resolveReleasedEdgeTarget({ ...travel, current, vx, vy });
      if (!edgeOpenAfterPull({ target, dx, vx, vy, canceled: false })) return;
      if (target === "workspaces") openWorkspaces();
      else setPanel(target);
    };
    return [pan, tap];
  }, [height]);
  const close = useMemo(() => () => setPanel(null), []);
  if (!shells.length && !watched.length) return null;
  const threads = panel === "bots" ? bots : activity.threads;
  return panel === null ? (
    <View
      gestureRecognizers={gestures}
      layout={{
        position: "absolute",
        right: 0,
        top: "44%",
        width: 36,
        height: 76,
        justifyContent: "center",
        alignItems: "flex-end",
      }}
    >
      <View
        layout={{ padding: 7, gap: 4, alignItems: "center" }}
        style={{ background: theme.secondaryFill, cornerRadius: 14 }}
      >
        <Icon
          name={waiting ? "exclamationmark.circle.fill" : "bolt.fill"}
          color={waiting ? theme.danger : theme.primaryText}
          size={15}
        />
        <Text fontSize={12} color={theme.foreground}>
          {String(activity.threads.length)}
        </Text>
      </View>
    </View>
  ) : (
    <View layout={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }}>
      <Pressable
        onPress={close}
        accessibilityTitle={m(panel === "bots" ? msg("Close Bots") : msg("Close Attention"))}
        layout={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }}
        style={{ background: "#00000055" }}
      />
      <View
        layout={{
          position: "absolute",
          top: "18%",
          bottom: "18%",
          left: 36 + insets.left,
          right: 12 + insets.right,
          padding: 8,
          borderWidth: 1,
        }}
        style={{ background: theme.screen, borderColor: theme.inputBorder, cornerRadius: 22 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center" }}>
          {(["attention", "bots"] as const).map((tab) => (
            <Pressable key={tab} onPress={() => setPanel(tab)} layout={{ padding: 12 }}>
              <Text
                fontSize={16}
                fontWeight="bold"
                color={tab === panel ? theme.primaryText : theme.muted}
              >
                {m(tab === "bots" ? msg("Bots") : msg("Attention"))}
              </Text>
            </Pressable>
          ))}
          <View layout={{ flex: 1 }} />
          <Pressable onPress={close} accessibilityTitle={m(msg("Close"))} layout={{ padding: 14 }}>
            <Icon name="xmark" color={theme.muted} size={16} />
          </Pressable>
        </View>
        {threads.length ? (
          <ActivityList key={panel} threads={threads} close={close} />
        ) : (
          <Text layout={{ padding: 16 }} color={theme.muted} fontSize={15}>
            {m(panel === "bots" ? msg("No bots yet") : msg("Nothing running or waiting on you"))}
          </Text>
        )}
      </View>
    </View>
  );
}
