import { useAtomValue } from "@effect/atom-react";
import { threadPersonStatus } from "@t3tools/client-runtime/state/thread-access";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadAccessEntry } from "@t3tools/contracts/multiplayer";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useNowMinuteMs } from "../../lib/clock";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { multiplayerEnvironment } from "../../state/threads";
import { useRemoveAccess } from "../multiplayer/useRemoveAccess";
import { useStopGuestSharing } from "../threads/ThreadGuestShare";
import { SettingsSection } from "./components/SettingsSection";

/** Who was let into single threads of the environment, each with the way to end it. */
export function SharedThreadsSection(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const gt = useGT();
  const now = useNowMinuteMs();
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const supported =
    useEnvironmentServerConfig(environmentId)?.environment.capabilities.guestShareList === true;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { data, error, refresh } = useEnvironmentQuery(
    supported ? serverEnvironment.guestShares({ environmentId, input: {} }) : null,
  );
  const { stopSharing, busy } = useStopGuestSharing(refresh);
  const entries = access?.canShare
    ? access.entries.filter(({ expiresAt }) => expiresAt === null || Date.parse(expiresAt) > now)
    : [];
  if (error === null && !data?.shares.length && entries.length === 0) return null;
  return (
    <SettingsSection title={gt`Shared threads`}>
      {error === null ? null : <Text className="p-4 text-sm text-danger-foreground">{error}</Text>}
      {entries.map((entry) => (
        <AccessRow key={entry.id} environmentId={environmentId} entry={entry} now={now} />
      ))}
      {(error === null ? data?.shares : null)?.map(({ threadId, shareId, title, guestName }) => (
        <SharedThreadRow
          key={threadId}
          title={title}
          description={guestName === null ? gt`Guest link active` : gt`${{ guestName }} is a guest`}
          action={gt`Stop sharing`}
          disabled={busy || !canOperate}
          onPress={() => stopSharing(scopeThreadRef(environmentId, threadId), shareId)}
        />
      ))}
    </SettingsSection>
  );
}

function AccessRow({
  environmentId,
  entry,
  now,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: ThreadAccessEntry;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const { remove, busy } = useRemoveAccess(scopeThreadRef(environmentId, entry.threadId));
  return (
    <SharedThreadRow
      title={entry.threadTitle}
      description={[entry.name, threadPersonStatus(entry, now, m)].join(" · ")}
      action={gt({ context: "verb, remove a person" })`Remove`}
      accessibilityLabel={gt`Remove ${{ name: entry.name }}`}
      disabled={busy}
      onPress={() => void remove({ id: entry.id, endedBy: "thread.access.remove" })}
    />
  );
}

function SharedThreadRow(props: {
  readonly title: string;
  readonly description: string;
  readonly action: string;
  readonly accessibilityLabel?: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <View className="flex-row items-center gap-3 p-4">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text numberOfLines={1} className="text-base text-foreground">
          {props.title}
        </Text>
        <Text numberOfLines={1} className="text-sm text-foreground-muted">
          {props.description}
        </Text>
      </View>
      <Button
        label={props.action}
        {...(props.accessibilityLabel === undefined
          ? {}
          : { accessibilityLabel: props.accessibilityLabel })}
        tone="text"
        disabled={props.disabled}
        onPress={props.onPress}
      />
    </View>
  );
}
