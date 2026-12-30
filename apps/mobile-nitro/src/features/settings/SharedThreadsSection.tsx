import { useAtomValue } from "@effect/atom-react";
import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import { threadPersonStatus } from "@t3tools/client-runtime/state/thread-access";
import { createThreadAccessListAtom } from "@t3tools/client-runtime/state/thread-sharing";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  createSharedThreadsAtom,
  type SharedThread,
  sharedThreadDetails,
  sharedThreadLine,
  type UnreadSharedThreads,
} from "@t3tools/client-runtime/shared-threads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadAccessEntry } from "@t3tools/contracts/multiplayer";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { multiplayerEnvironment } from "../../state/multiplayer.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { useRemoveAccess } from "../multiplayer/useMultiplayerAction.ts";
import { useStopGuestSharing } from "../thread/ThreadGuestShare.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { MatrixListRow } from "./EnvironmentMatrix.tsx";

const sharedThreadsAtom = createSharedThreadsAtom({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  guestShares: serverEnvironment.guestShares,
});

const threadAccessListAtom = createThreadAccessListAtom(multiplayerEnvironment);

const readAgain = (environmentId: EnvironmentId) =>
  appAtomRegistry.refresh(serverEnvironment.guestShares({ environmentId, input: {} }));

/** Who was let into single threads, and the older guest links that still work, on every environment in view. */
export function SharedThreadsSection(props: {
  readonly environments: ReadonlyArray<AccessEnvironment>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const nowMs = useNowMinuteMs();
  const { environments } = props;
  const { threads, unread } = useAtomValue(
    sharedThreadsAtom(environments.map(({ environmentId }) => environmentId)),
  );
  const people = useAtomValue(
    threadAccessListAtom(environments.map(({ environmentId }) => environmentId)),
  ).filter(({ entry }) => entry.expiresAt === null || Date.parse(entry.expiresAt) > nowMs);
  const { stopSharing, busy } = useStopGuestSharing(({ environmentId }) =>
    readAgain(environmentId),
  );
  if (people.length === 0 && threads.length === 0 && unread.length === 0) return null;

  const open = async (thread: SharedThread) => {
    const { environmentId, threadId, shareId } = thread;
    const pressed = await showAlert(thread.title, sharedThreadDetails(thread, Date.now(), m), [
      { title: m(msg("Close")), style: "cancel" },
      { title: m(msg("Open thread")) },
      ...(thread.canStop ? [{ title: m(msg("Stop sharing")), style: "destructive" as const }] : []),
    ]);
    if (pressed === 1) openAppLink({ kind: "thread", environmentId, threadId });
    else if (pressed === 2) await stopSharing({ environmentId, threadId }, shareId);
  };
  const failed = m(msg("Couldn't load shared threads"));
  const explain = async ({ environmentId, error }: UnreadSharedThreads) => {
    const pressed = await showAlert(
      failed,
      errorDisplayMessage(error, m) ?? m(msg("The environment request failed.")),
      [{ title: m(msg("Close")), style: "cancel" }, { title: m(msg("Try again")) }],
    );
    if (pressed === 1) readAgain(environmentId);
  };

  return (
    <GroupedSection separated title={m(msg("Shared threads"))}>
      {people.map(({ key, environmentId, entry }) => (
        <AccessRow
          key={key}
          environmentId={environmentId}
          entry={entry}
          environmentLabel={
            environments.length > 1
              ? (environments.find((shown) => shown.environmentId === environmentId)?.label ?? null)
              : null
          }
          nowMs={nowMs}
        />
      ))}
      {threads.map((thread) => (
        <MatrixListRow
          key={thread.key}
          leading={<Icon name="person.2" size={22} color={theme.iconMuted} />}
          title={thread.title}
          note={{
            tone: "muted",
            text: sharedThreadLine(thread, environments.length > 1, nowMs, m),
          }}
          oneLine
          chevron
          disabled={busy}
          onPress={() => void open(thread)}
        />
      ))}
      {unread.map((environment) => (
        <MatrixListRow
          key={environment.environmentId}
          leading={<Icon name="exclamationmark.triangle" size={22} color={theme.iconMuted} />}
          title={environment.label}
          note={{ tone: "muted", text: environment.retrying ? m(msg("Checking…")) : failed }}
          oneLine
          chevron
          disabled={environment.retrying}
          onPress={() => void explain(environment)}
        />
      ))}
    </GroupedSection>
  );
}

/** Someone let into one thread. A tap opens the thread or ends their access. */
function AccessRow(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly entry: ThreadAccessEntry;
  readonly nowMs: number;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, entry } = props;
  const { threadId, threadTitle, name } = entry;
  const { remove, busy } = useRemoveAccess({ environmentId, threadId });
  const line = [props.environmentLabel, name, threadPersonStatus(entry, props.nowMs, m)]
    .filter((part) => part !== null)
    .join(" · ");
  const open = async () => {
    const pressed = await showAlert(threadTitle, line, [
      { title: m(msg("Close")), style: "cancel" },
      { title: m(msg("Open thread")) },
      { title: m(msg`Remove ${{ name }}`), style: "destructive" },
    ]);
    if (pressed === 1) openAppLink({ kind: "thread", environmentId, threadId });
    else if (pressed === 2) await remove({ id: entry.id, endedBy: "thread.access.remove" });
  };
  return (
    <MatrixListRow
      leading={<Icon name="person.2" size={22} color={theme.iconMuted} />}
      title={threadTitle}
      note={{ tone: "muted", text: line }}
      oneLine
      chevron
      disabled={busy}
      onPress={() => void open()}
    />
  );
}
