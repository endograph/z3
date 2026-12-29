import { filterEnvironmentRows } from "@t3tools/client-runtime/state/environment-page";
import { useAtomValue } from "@effect/atom-react";
import { watchingLabel } from "@t3tools/client-runtime/state/thread-watches";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useState } from "react";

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
        <GroupedSection>
          {shown.map(({ thread, member, mine }) => {
            const watch = watched.get(thread.id);
            return (
              <GroupedRow
                key={thread.id}
                title={thread.title}
                icon={watch ? "eye" : mine ? "text.bubble" : "person.2"}
                subtitle={[
                  member?.name,
                  watch ? m(watchingLabel) : !mine ? m(msg("Read only")) : null,
                  thread.branch,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onPress={() =>
                  openAppLink({ kind: "thread", environmentId: id, threadId: thread.id })
                }
              />
            );
          })}
        </GroupedSection>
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
