import { filterEnvironmentRows } from "@t3tools/client-runtime/state/environment-page";
import { useAtomValue } from "@effect/atom-react";
import { threadByline } from "@t3tools/client-runtime/state/thread-watches";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { resolveThreadProviderInstance } from "@t3tools/client-runtime/state/thread-provider-instance";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
  withoutSidebarRowItem,
} from "@t3tools/client-runtime/thread-row-layout";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { Fragment, useState } from "react";

import { Pressable } from "../../ui/Pressable.tsx";
import { FollowedThreadLines, threadCardLines } from "../home/ThreadListRow.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { useTheme } from "../../ui/theme.ts";
import { environmentProjects } from "../../state/threads.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { threadListEnvironmentsAtom } from "../../state/threadList.ts";
import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { invitations } from "../../state/multiplayer.ts";
import { environmentRows } from "../../state/threadSharing.ts";
import { threadWatches } from "../../state/threadWatches.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { FieldRow, SettingsPage, Note } from "../settings/controls.tsx";

function Threads({ id }: { readonly id: EnvironmentId }) {
  const m = useMessages();
  const rows = useAtomValue(environmentRows(id));
  const theme = useTheme();
  const preferences = useAtomValue(preferencesAtom);
  const rowLayout = withoutSidebarRowItem(
    resolveSidebarRowLayout(preferences.threadRowLayout, MOBILE_DEFAULT_STORED_LAYOUT),
    "terminals",
  );
  const { providersByEnvironmentId, machineByEnvironmentId } = useAtomValue(
    threadListEnvironmentsAtom,
  );
  const providers = providersByEnvironmentId.get(id);
  const environments = useAtomValue(environmentPresentations.presentationsAtom);
  const projects = new Map(
    useAtomValue(environmentProjects.projectsAtom)
      .filter((p) => p.environmentId === id)
      .map((p) => [p.id, p]),
  );
  const now = useNowMinuteMs();
  const watched = new Map(
    useAtomValue(threadWatches.rowsAtom)
      .filter((row) => row.ref.environmentId === id)
      .map((row) => [row.ref.threadId, row]),
  );
  const [query, setQuery] = useState("");
  const shown = filterEnvironmentRows(rows, query);
  return (
    <>
      <GroupedSection>
        <FieldRow placeholder={m(msg("Search threads"))} defaultValue="" onChange={setQuery} />
      </GroupedSection>
      {shown.length ? (
        shown.map(({ thread, member, mine }) => {
          const watch = watched.get(thread.id);
          const { prefix, watching } = threadByline(
            mine ? null : member,
            !mine,
            watch ? (watch.unread ? "unread" : "watching") : null,
            m(msg("Read only")),
          );
          const project = projects.get(thread.projectId) ?? null;
          return (
            <Fragment key={thread.id}>
              <Pressable
                layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 10 }}
                onPress={() =>
                  openAppLink({ kind: "thread", environmentId: id, threadId: thread.id })
                }
              >
                {threadCardLines(
                  {
                    thread,
                    displayTitle: prefix + thread.title,
                    watching,
                    wokeAt: null,
                    pinned: thread.pinnedAt != null,
                    hasQueuedMessages: false,
                    timeLabel: formatCompactRelativeTime(
                      resolveThreadActivityTimestamp(thread) ?? thread.createdAt,
                      m,
                      now,
                    ),
                    context: {
                      project,
                      projectDisplayName: project?.title ?? null,
                      projectIconFallbacks: undefined,
                      environmentLabel:
                        environments.size > 1
                          ? (environments.get(id)?.entry.target.label ?? null)
                          : null,
                      machine: machineByEnvironmentId.get(id),
                      providers,
                      providerInstance: resolveThreadProviderInstance(providers, thread),
                      searchMatch: undefined,
                      searchQuery: "",
                      titleQuery: query,
                      rowLayout,
                      selected: false,
                    },
                  },
                  theme,
                  m,
                )}
              </Pressable>
              <FollowedThreadLines thread={thread} />
            </Fragment>
          );
        })
      ) : (
        <Note>{query.trim() ? m(msg("No results")) : m(msg("No threads yet"))}</Note>
      )}
    </>
  );
}

export function EnvironmentThreadsScreen() {
  const m = useMessages();
  const invited = useAtomValue(invitations.environmentsAtom);
  const environments = [...useAtomValue(environmentPresentations.presentationsAtom)].filter(
    ([id]) => !invited.has(id),
  );
  const [selected, setSelected] = useState<EnvironmentId>();
  const active = (
    environments.find(([id]) => id === selected) ??
    environments.find(([, e]) => e.connection.phase === "connected") ??
    environments[0]
  )?.[0];
  return (
    <SettingsPage lazy>
      <GroupedSection title={m(msg("Environments"))}>
        {environments.map(([id, { entry, connection }]) => (
          <GroupedRow
            key={id}
            icon={id === active ? "checkmark" : "server.rack"}
            title={entry.target.label}
            {...(connection.phase === "connected" ? {} : { detail: m(msg("Offline")) })}
            onPress={() => setSelected(id)}
          />
        ))}
        <GroupedRow
          icon="plus"
          title={m(msg("Add environment"))}
          onPress={() => openAppLink({ kind: "settings", screen: { name: "AddEnvironment" } })}
        />
      </GroupedSection>
      {active ? <Threads key={active} id={active} /> : null}
    </SettingsPage>
  );
}
