import { followedThreadLabel } from "@t3tools/client-runtime/state/follows";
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
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useIsMarkedShared } from "../../state/threadSharing";
import { SHARED_TINT_CLASS_NAME } from "./guestMessageStyle";
import {
  selectedThreadRowColors,
  type getThreadListRowAppearance,
} from "./thread-list-row-appearance";
import { followedThreadLines } from "../../state/threads";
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
  const links = useAtomValue(
    followedThreadLines(props.preview || props.selectionMode ? null : ref),
  );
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
    links,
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

function FollowedThreadSharedMark(ref: ScopedThreadRef) {
  return useIsMarkedShared(ref) ? <SharedThreadMark /> : null;
}

export function withBeforeTitle(before: ReactNode, title: ReactNode) {
  if (!before) return title;
  return (
    <View className="min-w-0 flex-row items-start gap-1.5">
      {before}
      <View className="min-w-0 shrink">{title}</View>
    </View>
  );
}

export function followedThreadRows(
  links: ReturnType<typeof useThreadRowSharing>["links"],
  sidebarPane: boolean,
  rowAppearance: ReturnType<typeof getThreadListRowAppearance>,
  onSelectThread: (thread: EnvironmentThreadShell) => void,
  showDivider: boolean,
  gt: ReturnType<typeof useGT>,
) {
  return (
    <>
      <View className={sidebarPane ? "pl-6 pr-3 pb-1" : "pl-11 pr-5 pb-1.5"}>
        {links.map((line) => {
          const target = line.thread;
          const label = followedThreadLabel(line, gt`Untitled thread`);
          return (
            <Pressable
              key={line.key}
              accessibilityRole="button"
              accessibilityLabel={gt`Followed threads` + ", " + label}
              disabled={!target}
              onPress={() => target && onSelectThread(target)}
              className="min-h-9 flex-row items-center gap-2 active:opacity-60 disabled:opacity-50"
            >
              <SymbolView
                name="link"
                size={14}
                tintColorClassName={rowAppearance.mutedIconTintClassName}
              />
              <Text
                numberOfLines={1}
                className={cn("flex-1 text-sm", rowAppearance.mutedForegroundClassName)}
              >
                {label}
              </Text>
              {target ? (
                <>
                  <FollowedThreadSharedMark
                    environmentId={target.environmentId}
                    threadId={target.id}
                  />
                  <SymbolView
                    name="chevron.right"
                    size={11}
                    tintColorClassName={rowAppearance.tertiaryIconTintClassName}
                  />
                </>
              ) : null}
            </Pressable>
          );
        })}
      </View>
      {showDivider ? <View className="ml-5 h-px bg-border-subtle" /> : null}
    </>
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
