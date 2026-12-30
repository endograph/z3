import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { threadPersonStatus } from "@t3tools/client-runtime/state/thread-access";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadAccessEntry } from "@t3tools/contracts/multiplayer";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { formatQueryError } from "../../state/forge.ts";
import { multiplayerEnvironment } from "../../state/multiplayer.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useRemoveAccess } from "../multiplayer/useMultiplayerAction.ts";
import { useStopGuestSharing } from "../thread/ThreadGuestShare.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";

const NO_SHARES = Atom.make(AsyncResult.initial<never>());

/** Who was let into single threads of the environment, each with the way to end it. */
export function SharedThreadsSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const now = useNowMinuteMs();
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.guestShareList === true,
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const sharesAtom = supported
    ? serverEnvironment.guestShares({ environmentId, input: {} })
    : NO_SHARES;
  const result = useAtomValue(sharesAtom);
  const error = result._tag === "Failure" ? formatQueryError(result.cause, m) : null;
  const shares = result._tag === "Success" ? result.value.shares : [];
  const { stopSharing, busy } = useStopGuestSharing(useAtomRefresh(sharesAtom));
  const entries = access?.canShare
    ? access.entries.filter(({ expiresAt }) => expiresAt === null || Date.parse(expiresAt) > now)
    : [];
  if (error === null && shares.length === 0 && entries.length === 0) return null;
  return (
    <GroupedSection title={m(msg("Shared threads"))} problem={error ?? undefined}>
      {entries.map((entry) => (
        <AccessRow key={entry.id} environmentId={environmentId} entry={entry} now={now} />
      ))}
      {shares.map(({ threadId, shareId, title, guestName }) => (
        <GroupedRow
          key={threadId}
          title={title}
          subtitle={
            guestName === null ? m(msg("Guest link active")) : m(msg`${{ guestName }} is a guest`)
          }
          accessory={
            <Button
              label={m(msg("Stop sharing"))}
              tone="text"
              compact
              disabled={busy || !canOperate}
              onPress={() => void stopSharing({ environmentId, threadId }, shareId)}
            />
          }
        />
      ))}
    </GroupedSection>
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
  const m = useMessages();
  const { remove, busy } = useRemoveAccess({ environmentId, threadId: entry.threadId });
  return (
    <GroupedRow
      title={entry.threadTitle}
      subtitle={[entry.name, threadPersonStatus(entry, now, m)].join(" · ")}
      accessory={
        <Button
          label={m(msg({ context: "verb, remove a person" })`Remove`)}
          tone="text"
          compact
          disabled={busy}
          onPress={() => void remove({ id: entry.id, endedBy: "thread.access.remove" })}
        />
      }
    />
  );
}
