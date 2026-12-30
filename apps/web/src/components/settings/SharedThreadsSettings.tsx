import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { guestLinkEnd, guestLinkStatus } from "@t3tools/client-runtime/shared-threads";
import { threadPersonStatus } from "@t3tools/client-runtime/state/thread-access";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { multiplayerEnvironment } from "~/state/threads";
import { textDirection } from "~/textDirection";
import { StopSharingButton } from "../chat/GuestShareControls";
import { RemoveAccessButton } from "../multiplayer/ShareThreadDialog";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Who was let into single threads of the environment, each with the way to end it. */
export function SharedThreadsSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const m = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);
  const searchableSetting = useSearchableSetting();
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.guestShareList === true,
  );
  const { data, error, refresh } = useEnvironmentQuery(
    supported ? serverEnvironment.guestShares({ environmentId, input: {} }) : null,
  );
  const entries = access?.canShare
    ? access.entries.filter(({ expiresAt }) => expiresAt === null || Date.parse(expiresAt) > nowMs)
    : [];
  if (error === null && !data?.shares.length && entries.length === 0) return null;
  return (
    <SettingsSection {...searchableSetting("shared-threads")}>
      {error === null ? null : (
        <SettingsRow title={<span className="text-destructive">{error}</span>} />
      )}
      {entries.map((entry) => (
        <SettingsRow
          key={entry.id}
          title={
            <ThreadLink
              environmentId={environmentId}
              threadId={entry.threadId}
              title={entry.threadTitle}
            />
          }
          description={
            <>
              <bdi>{entry.name}</bdi>
              {" · "}
              {threadPersonStatus(entry, nowMs, m)}
            </>
          }
          control={
            <RemoveAccessButton
              threadRef={scopeThreadRef(environmentId, entry.threadId)}
              person={{ ...entry, endedBy: "thread.access.remove" }}
            />
          }
        />
      ))}
      {(error === null ? data?.shares : null)?.map(
        ({ threadId, shareId, title, guestName, expiresAt }) => (
          <SettingsRow
            key={threadId}
            title={<ThreadLink environmentId={environmentId} threadId={threadId} title={title} />}
            description={[
              guestLinkStatus(guestName, m),
              guestLinkEnd(environmentId, expiresAt, nowMs, m),
            ]
              .filter((part) => part !== null)
              .join(" · ")}
            control={
              <StopSharingButton
                threadRef={scopeThreadRef(environmentId, threadId)}
                shareId={shareId}
                onStopped={refresh}
              />
            }
          />
        ),
      )}
    </SettingsSection>
  );
}

const ThreadLink = ({
  environmentId,
  threadId,
  title,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
}) => (
  <Link
    to="/$environmentId/$threadId"
    params={{ environmentId, threadId }}
    dir={textDirection(title)}
    className="underline-offset-2 hover:underline"
  >
    {title}
  </Link>
);
