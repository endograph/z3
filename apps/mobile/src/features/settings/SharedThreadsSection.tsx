import { useAtomValue } from "@effect/atom-react";
import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import { threadPersonStatus } from "@t3tools/client-runtime/state/thread-access";
import { createThreadAccessListAtom } from "@t3tools/client-runtime/state/thread-sharing";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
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
import { useGT, useMessages } from "gt-react-native";

import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { useNowMinuteMs } from "../../lib/clock";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { multiplayerEnvironment } from "../../state/threads";
import { useRemoveAccess } from "../multiplayer/useRemoveAccess";
import { useStopGuestSharing } from "../threads/ThreadGuestShare";
import { MatrixListRow } from "./components/EnvironmentMatrix";
import { SettingsSection } from "./components/SettingsSection";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

const sharedThreadsAtom = createSharedThreadsAtom({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  guestShares: serverEnvironment.guestShares,
});

const threadAccessListAtom = createThreadAccessListAtom(multiplayerEnvironment);

const readAgain = (environmentId: EnvironmentId) =>
  appAtomRegistry.refresh(serverEnvironment.guestShares({ environmentId, input: {} }));

const RowIcon = (props: { readonly name: AppSymbolName }) => (
  <SymbolView
    name={props.name}
    size={22}
    tintColorClassName="accent-icon-muted"
    type="monochrome"
  />
);

/** Who was let into single threads, and the older guest links that still work, on every environment in view. */
export function SharedThreadsSection(props: {
  readonly environments: ReadonlyArray<AccessEnvironment>;
}) {
  const gt = useGT();
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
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

  const open = (thread: SharedThread) => {
    const { environmentId, threadId, shareId } = thread;
    Dialog.alert(thread.title, sharedThreadDetails(thread, Date.now(), m), [
      { text: gt`Close`, style: "cancel" },
      {
        text: gt`Open thread`,
        onPress: () =>
          selectDetail({
            name: "Thread",
            params: { environmentId: String(environmentId), threadId: String(threadId) },
          }),
      },
      ...(thread.canStop
        ? [
            {
              text: gt`Stop sharing`,
              style: "destructive" as const,
              onPress: () => stopSharing({ environmentId, threadId }, shareId),
            },
          ]
        : []),
    ]);
  };
  const failed = gt`Couldn't load shared threads`;
  const explain = ({ environmentId, error }: UnreadSharedThreads) =>
    Dialog.alert(failed, errorDisplayMessage(error, m) ?? gt`The environment request failed.`, [
      { text: gt`Close`, style: "cancel" },
      { text: gt`Try again`, onPress: () => readAgain(environmentId) },
    ]);

  return (
    <SettingsSection separated title={gt`Shared threads`}>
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
          leading={<RowIcon name="person.2" />}
          title={thread.title}
          note={{
            tone: "muted",
            text: sharedThreadLine(thread, environments.length > 1, nowMs, m),
          }}
          oneLine
          chevron
          disabled={busy}
          onPress={() => open(thread)}
        />
      ))}
      {unread.map((environment) => (
        <MatrixListRow
          key={environment.environmentId}
          leading={<RowIcon name="exclamationmark.triangle" />}
          title={environment.label}
          note={{ tone: "muted", text: environment.retrying ? gt`Checking…` : failed }}
          oneLine
          chevron
          disabled={environment.retrying}
          onPress={() => explain(environment)}
        />
      ))}
    </SettingsSection>
  );
}

/** Someone let into one thread. A tap opens the thread or ends their access. */
function AccessRow(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly entry: ThreadAccessEntry;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const { environmentId, entry } = props;
  const { threadId, threadTitle, name } = entry;
  const { remove, busy } = useRemoveAccess(scopeThreadRef(environmentId, threadId));
  const line = [props.environmentLabel, name, threadPersonStatus(entry, props.nowMs, m)]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <MatrixListRow
      leading={<RowIcon name="person.2" />}
      title={threadTitle}
      note={{ tone: "muted", text: line }}
      oneLine
      chevron
      disabled={busy}
      onPress={() =>
        Dialog.alert(threadTitle, line, [
          { text: gt`Close`, style: "cancel" },
          {
            text: gt`Open thread`,
            onPress: () =>
              selectDetail({
                name: "Thread",
                params: { environmentId: String(environmentId), threadId: String(threadId) },
              }),
          },
          {
            text: gt`Remove ${{ name }}`,
            style: "destructive",
            onPress: () => void remove({ id: entry.id, endedBy: "thread.access.remove" }),
          },
        ])
      }
    />
  );
}
