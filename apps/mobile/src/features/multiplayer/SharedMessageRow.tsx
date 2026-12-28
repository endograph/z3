import type { SharedTimelineEntry } from "@t3tools/client-runtime/state/follows";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { part, plural, useGT } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/** What was said in a followed thread, in place in this feed. */
export function SharedMessageRow(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: SharedTimelineEntry;
  readonly time: string | null;
  /** The feed's own reply rendering. */
  readonly renderMarkdown: (text: string) => ReactNode;
}) {
  const gt = useGT();
  const { entry } = props;
  const { activity, member } = entry;
  const isAgent = entry.author === "agent";
  // A followed thread of this person's own goes by its title.
  const name = member?.name ?? entry.title;
  const status =
    activity.type === "working"
      ? activity.detail
        ? gt`Working: ${{ step: activity.detail }}`
        : gt`Working`
      : activity.type === "waiting"
        ? member === null
          ? gt`Waiting for you`
          : gt`Waiting for ${{ name: member.name }}`
        : activity.type === "queued"
          ? gt`Queued`
          : activity.type === "stopped"
            ? gt`Stopped`
            : activity.type === "settled"
              ? gt`Settled their thread`
              : props.time;
  return (
    <View className="mb-1 flex-row gap-2.5 px-1 pb-4">
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="size-6 items-center justify-center rounded-full bg-fuchsia-500/14"
      >
        <Text className="font-t3-medium text-2xs text-adaptive-fuchsia-600-300">
          {[...name][0]?.toUpperCase()}
        </Text>
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <View className="min-h-6 flex-row items-center gap-2">
          <Text numberOfLines={1} className="max-w-[60%] font-t3-medium text-sm text-foreground">
            {isAgent && member !== null ? gt`${{ name: member.name }}'s agent` : name}
          </Text>
          <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
            {status}
          </Text>
        </View>
        {entry.text === "" ? null : isAgent ? (
          props.renderMarkdown(entry.text)
        ) : (
          <View className="self-start rounded-[20px] bg-fuchsia-500/14 px-3.5 py-2.5">
            <Text selectable className="text-base text-foreground">
              {entry.text}
            </Text>
          </View>
        )}
        {entry.attachments > 0 ? (
          <Text className="text-xs text-foreground-muted">
            {gt`${plural(
              { count: entry.attachments },
              {
                one: part`${{ count: entry.attachments }} attachment`,
                other: part`${{ count: entry.attachments }} attachments`,
              },
            )}`}
          </Text>
        ) : null}
        {entry.activeRunId === null ? null : (
          <StopRunButton
            key={entry.activeRunId}
            environmentId={entry.environmentId}
            threadId={entry.threadId}
            runId={entry.activeRunId}
            name={name}
          />
        )}
      </View>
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
