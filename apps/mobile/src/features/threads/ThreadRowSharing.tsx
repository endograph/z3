import Svg, { Circle, Path } from "react-native-svg";
import { withUniwind } from "uniwind";
import { followReach } from "../../state/threadFollows";
import { useIsInvited } from "../../state/invitations";
import { useOtherPersonsThread } from "../multiplayer/useMultiplayer";
import {
  memberHandle,
  watchingLabel,
  threadByline,
} from "@t3tools/client-runtime/state/thread-watches";
import { threadWatches } from "../../state/threadWatches";
import { useAtomValue } from "@effect/atom-react";

import { SHARED_THREAD } from "@t3tools/client-runtime/state/thread-access";

import { useIsMarkedShared } from "../../state/threadSharing";
import { SHARED_TINT_CLASS_NAME } from "./guestMessageStyle";
import { selectedThreadRowColors } from "./thread-list-row-appearance";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { NavigationProp } from "@react-navigation/native";
import type { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { MessageResolver } from "../../i18n/messages";
import type { ThreadRowMetrics } from "./thread-list-items";

export function useThreadRowSharing(
  props: {
    readonly thread: EnvironmentThreadShell;
    readonly preview?: boolean | undefined;
    readonly selectionMode?: boolean | undefined;
    readonly selected?: boolean | undefined;
  },
  metrics: ThreadRowMetrics,
  gt: ReturnType<typeof useGT>,
  m: MessageResolver,
  navigation: Pick<NavigationProp<ReactNavigation.RootParamList>, "navigate">,
) {
  const { thread } = props;
  const selected = props.selected === true;
  const selectionMode = props.selectionMode === true;
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const owner = useOtherPersonsThread(ref);
  const watch = useAtomValue(threadWatches.indicator(ref));
  const { readOnly, watching, prefix } = threadByline(
    owner,
    useIsInvited(ref.environmentId),
    watch,
    gt`Read only`,
  );
  const displayTitle = prefix + thread.title;
  const isShared = useIsMarkedShared(props.preview ? null : ref);
  const connected = useAtomValue(followReach.hasConnectionsAtom(ref));
  const connections =
    connected && !props.preview && !selectionMode ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Connections`}
        hitSlop={5}
        onPress={() => navigation.navigate("ThreadFollows", ref)}
        className="active:opacity-60"
      >
        <ThemedSvg
          width={15}
          height={15}
          viewBox="0 0 24 24"
          colorClassName={
            selected ? selectedThreadRowColors.mutedIconTintClassName : "accent-icon-muted"
          }
          stroke="currentColor"
          strokeWidth={2}
          fill="currentColor"
          accessible={false}
        >
          <Path d="M12 4V9M4 18L9.4 13.5M20 18L14.6 13.5" fill="none" />
          <Circle cx={12} cy={3.5} r={1.7} />
          <Circle cx={4} cy={18} r={1.7} />
          <Circle cx={20} cy={18} r={1.7} />
          <Circle cx={12} cy={12} r={3} fill="none" />
        </ThemedSvg>
      </Pressable>
    ) : null;
  const openOwner =
    owner && !props.preview && !selectionMode
      ? () =>
          navigation.navigate("MemberProfile", {
            environmentId: thread.environmentId,
            memberId: owner.id,
          })
      : null;
  const ownerPill = owner ? (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={memberHandle(owner.name)}
      disabled={!openOwner}
      onPress={openOwner ?? undefined}
      hitSlop={{ top: 5, bottom: 5, left: 3, right: 3 }}
      className={cn(
        "max-w-[45%] flex-row items-center gap-1 rounded-full px-2 active:opacity-70",
        selected ? "bg-thread-selected-foreground/15" : "bg-primary/10",
      )}
      style={{ minHeight: metrics.titleLineHeight }}
    >
      {watch === "unread" ? (
        <View
          className={cn(
            "size-1.5 rounded-full",
            selected ? "bg-thread-selected-foreground" : "bg-primary",
          )}
        />
      ) : null}
      <Text
        numberOfLines={1}
        className={cn(
          "shrink text-sm font-t3-medium",
          selected ? selectedThreadRowColors.foregroundClassName : "text-primary",
        )}
      >
        {memberHandle(owner.name)}
      </Text>
    </Pressable>
  ) : null;
  const titleText = owner ? thread.title : displayTitle;
  const sharedMark = isShared ? (
    <SharedThreadMark
      tintColorClassName={selected ? selectedThreadRowColors.iconTintClassName : undefined}
    />
  ) : null;

  const accessibleTitle =
    (watching ? m(watchingLabel) + ", " : "") +
    (isShared ? m(SHARED_THREAD) + ", " : "") +
    displayTitle;
  return {
    readOnly,
    watching,
    connections,
    titleText,
    sharedMark,
    ownerPill,
    openOwner,
    accessibleTitle,
    ownerAction:
      owner && openOwner ? { name: "memberProfile", label: memberHandle(owner.name) } : null,
  };
}

/** Marks a thread other people can see. */
function SharedThreadMark(props: { readonly tintColorClassName?: string | undefined }) {
  return (
    <SymbolView
      name="person.2"
      size={14}
      tintColorClassName={props.tintColorClassName ?? SHARED_TINT_CLASS_NAME}
      type="monochrome"
    />
  );
}

const ThemedSvg = withUniwind(Svg);

export function withBeforeTitle(before: ReactNode, title: ReactNode) {
  if (!before) return title;
  return (
    <View className="min-w-0 flex-row items-start gap-1.5">
      {before}
      <View className="min-w-0 shrink">{title}</View>
    </View>
  );
}

const noop = () => {};
/** Rows that open a thread without offering swipe or long-press edits. */
export const browseThreadRowProps = {
  onOpenThreadPullRequests: noop,
  onDeleteThread: noop,
  onNewThreadOnBranch: noop,
  onRenameThread: noop,
  onRegenerateThreadTitle: noop,
  onSettleThread: async () => false,
  onSnoozeThread: noop,
  onUnsnoozeThread: noop,
  onUnsettleThread: noop,
  onArchiveThread: noop,
  onPinThread: noop,
  onUnpinThread: noop,
  onSetThreadAutoSettle: noop,
  settlementSupported: false,
  snoozeSupported: false,
  snoozePresets: undefined,
  pinningSupported: false,
  autoSettleOptOutSupported: false,
  titleRegenerationSupported: false,
  canOperateThread: false,
  triageOnly: false,
  canShare: false,
  canMoveThreads: false,
  onSwipeableWillOpen: noop,
  onSwipeableClose: noop,
} as const;
