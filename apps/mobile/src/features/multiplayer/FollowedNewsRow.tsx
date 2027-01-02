import { useAtomValue } from "@effect/atom-react";
import {
  type FollowedNewsItem,
  followedItemLine,
  followedMessageCount,
  followedNewsByThread,
  followedNewsSummary,
  followedRowsShown,
  followedThreadName,
  type FollowedThreadNews,
} from "@t3tools/client-runtime/state/followed-news";
import type { SharedTimelineEntry } from "@t3tools/client-runtime/state/follows";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { type ColorValue, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { environmentIdentitiesAtom } from "../../state/presentation";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import type { FollowedNewsFeedEntry } from "../threads/followedNewsFeed";
import { ThreadDisclosureChevron } from "../threads/thread-work-log";
import { useOpenLinkedThread, useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";

interface RowProps {
  readonly environmentId: EnvironmentId;
  readonly row: FollowedNewsFeedEntry;
  readonly formatTime: (at: string) => string;
  readonly iconColor: ColorValue;
  readonly expandedRows: Readonly<Record<string, boolean>>;
  readonly onToggle: (groupId: string, anchorKey: string) => void;
  readonly onToggleRow: (rowId: string, anchorKey: string) => void;
  /** The feed's own reply rendering. */
  readonly renderMarkdown: (text: string) => ReactNode;
}

/** News of followed threads as one quiet line, which unfolds to what was said there. */
export function FollowedNewsRow(props: RowProps) {
  const m = useMessages();
  const { row } = props;
  const { parts, status, needsYou } = followedNewsSummary(row.news, props.formatTime, m);
  return (
    <View className="mb-1 px-1 pb-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: row.expanded }}
        onPress={() => props.onToggle(row.id, row.id)}
        className="min-h-[44px] flex-row items-center gap-2 active:opacity-70"
      >
        <SymbolView name="eye" size={15} tintColor={props.iconColor} />
        <View className="min-w-0 flex-1 flex-row items-center gap-1">
          <Text numberOfLines={1} className="shrink text-sm text-foreground-muted">
            {parts.join(" · ")}
          </Text>
          {status === null ? null : (
            <Text
              numberOfLines={1}
              className={cn(
                "max-w-[55%] shrink-0 text-sm",
                needsYou ? "font-t3-medium text-foreground" : "text-foreground-muted",
              )}
            >
              {`· ${status}`}
            </Text>
          )}
        </View>
        <ThreadDisclosureChevron
          expanded={row.expanded}
          collapsedDirection="right"
          size={15}
          tintColor={props.iconColor}
        />
      </Pressable>
      {row.expanded ? <UnfoldedNews {...props} /> : null}
    </View>
  );
}

function UnfoldedNews(props: RowProps) {
  const { threads, replies } = followedNewsByThread(props.row.news);
  return (
    <View className="ml-2 gap-3 border-l border-border-subtle pl-4">
      {threads.map((news) => (
        <ThreadNews
          key={news.key}
          {...props}
          news={news}
          showsName={threads.length > 1 || replies.length > 0}
        />
      ))}
      {replies.length > 0 ? <NewsItems {...props} listKey="here" items={replies} /> : null}
    </View>
  );
}

function ThreadNews(
  props: RowProps & { readonly news: FollowedThreadNews; readonly showsName: boolean },
) {
  const gt = useGT();
  const m = useMessages();
  const openThread = useOpenLinkedThread();
  const openLinkedThread = useOpenLinkedThreadRead();
  const identities = useAtomValue(environmentIdentitiesAtom);
  const { thread, items, messages, key } = props.news;
  const { title } = thread;
  const label = identities.find(
    ({ environmentId }) => environmentId === thread.environmentId,
  )?.label;
  const isElsewhere = thread.environmentId !== props.environmentId;
  const running = items.findLast(
    (item): item is SharedTimelineEntry => item.author !== "here" && item.activeRunId !== null,
  );
  return (
    <View>
      {props.showsName || (isElsewhere && label !== undefined) ? (
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
          {[
            followedThreadName(thread),
            ...(isElsewhere && label !== undefined ? [label] : []),
            ...(messages > 0 ? [followedMessageCount(messages, m)] : []),
          ].join(" · ")}
        </Text>
      ) : null}
      <NewsItems {...props} listKey={key} items={items} />
      <Pressable
        accessibilityRole="link"
        onPress={() =>
          isElsewhere
            ? openLinkedThread(
                thread,
                { viaEnvironmentId: props.environmentId, label: label ?? "" },
                title,
              )
            : openThread(thread)
        }
        className="min-h-[44px] justify-center active:opacity-70"
      >
        <Text numberOfLines={1} className="text-sm text-primary-text">
          {gt`Open ${{ title }}`}
        </Text>
      </Pressable>
      {running === undefined || running.activeRunId === null ? null : (
        <StopRunButton
          key={running.activeRunId}
          environmentId={thread.environmentId}
          threadId={thread.threadId}
          runId={running.activeRunId}
          name={thread.member?.name ?? title}
        />
      )}
    </View>
  );
}

function NewsItems(
  props: RowProps & {
    readonly listKey: string;
    readonly items: ReadonlyArray<FollowedNewsItem>;
  },
) {
  const gt = useGT();
  const { row, listKey, items } = props;
  const allKey = `${row.id}:${listKey}:all`;
  const { first, hidden, last } = followedRowsShown(items, props.expandedRows[allKey] ?? false);
  return (
    <>
      {first.map((item) => (
        <NewsItem key={item.id} {...props} item={item} />
      ))}
      {hidden > 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => props.onToggleRow(allKey, row.id)}
          className="min-h-10 justify-center active:opacity-70"
        >
          <Text className="text-sm text-foreground-muted">
            {gt`${plural(
              { count: hidden },
              {
                one: part`Show ${{ count: hidden }} more`,
                other: part`Show ${{ count: hidden }} more`,
              },
            )}`}
          </Text>
        </Pressable>
      ) : null}
      {last.map((item) => (
        <NewsItem key={item.id} {...props} item={item} />
      ))}
    </>
  );
}

function NewsItem(props: RowProps & { readonly item: FollowedNewsItem }) {
  const m = useMessages();
  const { item, row } = props;
  const expanded = props.expandedRows[item.id] ?? false;
  const { author, line } = followedItemLine(item, m);
  const isLive = item.author !== "here" && item.activeRunId !== null;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded, disabled: item.text === "" }}
        disabled={item.text === ""}
        onPress={() => props.onToggleRow(item.id, row.id)}
        className="min-h-10 flex-row items-center gap-2 active:opacity-70"
      >
        <Text numberOfLines={1} className="w-16 text-sm text-foreground-muted">
          {author}
        </Text>
        <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground">
          {expanded ? "" : line}
        </Text>
        {isLive ? null : (
          <Text className="text-xs text-foreground-muted tabular-nums">
            {props.formatTime(item.createdAt)}
          </Text>
        )}
      </Pressable>
      {!expanded || item.text === "" ? null : item.author === "person" ? (
        <Text selectable className="pb-2 text-base text-foreground">
          {item.text}
        </Text>
      ) : (
        <View className="pb-2">{props.renderMarkdown(item.text)}</View>
      )}
    </View>
  );
}

/** Stops this one run. Their queue, thread and agent process stay theirs. */
function StopRunButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: SharedTimelineEntry["threadId"];
  readonly runId: NonNullable<SharedTimelineEntry["activeRunId"]>;
  readonly name: string;
}) {
  const gt = useGT();
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn, "stop another person's agent");
  const canStop = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const [busy, setBusy] = useState(false);
  if (!canStop) return null;
  const stop = async () => {
    setBusy(true);
    const result = await interrupt({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, runId: props.runId },
    });
    // The row says that it stopped; only a failure lets them try again.
    if (result._tag === "Failure") setBusy(false);
  };
  return (
    <Button
      label={gt({ context: "verb, stop another person's agent" })`Stop`}
      accessibilityLabel={gt`Stop ${{ name: props.name }}'s agent`}
      icon="stop.fill"
      size="compact"
      loading={busy}
      onPress={() => void stop()}
    />
  );
}
