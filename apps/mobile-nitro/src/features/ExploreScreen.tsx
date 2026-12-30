import { useAtomValue } from "@effect/atom-react";
import {
  exploreSections,
  exploreSummary,
  exploreTitles,
} from "@t3tools/client-runtime/state/explore";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useMessages } from "../i18n/messages.ts";
import { openAppLink, openTabDetail } from "../navigation/rootNavigation.ts";
import { exploreAtom } from "../state/explore.ts";
import { sharedEnvironmentIdsAtom } from "../state/multiplayer.ts";
import { GroupedSection } from "../ui/Grouped.tsx";
import { SettingsPage, ActionRow, FieldRow, Note } from "./settings/controls.tsx";

const icons = { environments: "desktopcomputer", people: "person.2", projects: "folder" };
export function ExploreScreen() {
  const m = useMessages();
  const items = useAtomValue(exploreAtom);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(20);
  const [path, setPath] = useState<string[]>([]);
  const chosen = items.find((item) => item.key === path.at(-1));
  const sections = exploreSections(items, query, chosen);
  const commons = useAtomValue(sharedEnvironmentIdsAtom);
  const sharedId =
    chosen?.kind === "environments" && commons.includes(chosen.environmentId)
      ? chosen.environmentId
      : null;
  return (
    <SettingsPage key={chosen?.key ?? "root"}>
      <GroupedSection title={m(msg("Explore"))}>
        {chosen ? (
          <ActionRow
            icon="chevron.left"
            title={m(msg("Back"))}
            line={chosen.name + " · " + exploreSummary(chosen, m)}
            onPress={() => setPath((prev) => prev.slice(0, -1))}
          />
        ) : (
          <FieldRow defaultValue={query} placeholder={m(msg("Search"))} onChange={setQuery} />
        )}
        {sharedId === null ? null : (
          <ActionRow
            icon="person.badge.plus"
            title={m(msg({ context: "verb, lets people into a commons" })`Share`)}
            onPress={() => openTabDetail("Chats", "ShareCommons", { environmentId: sharedId })}
          />
        )}
      </GroupedSection>
      {sections.map(({ kind, items: entries }) => (
        <GroupedSection key={kind} title={m(exploreTitles[kind])} separated>
          {entries.map((item) => (
            <ActionRow
              key={item.key}
              icon={icons[kind]}
              title={item.name}
              line={exploreSummary(item, m)}
              onPress={() => {
                setLimit(20);
                setPath((prev) => [...prev, item.key]);
              }}
            />
          ))}
        </GroupedSection>
      ))}
      {chosen ? (
        <GroupedSection title={m(msg("Threads"))} separated>
          {chosen.rows.length === 0 ? (
            <Note>{m(msg("No threads"))}</Note>
          ) : (
            chosen.rows.slice(0, limit).map(({ thread }) => (
              <ActionRow
                key={thread.id}
                icon="text.bubble"
                title={thread.title || m(msg("Untitled thread"))}
                onPress={() =>
                  openAppLink({
                    kind: "thread",
                    environmentId: thread.environmentId,
                    threadId: thread.id,
                  })
                }
              />
            ))
          )}
          {chosen.rows.length > limit ? (
            <ActionRow
              icon="ellipsis"
              title={m(msg("Show more"))}
              onPress={() => setLimit((n) => n + 20)}
            />
          ) : null}
        </GroupedSection>
      ) : !sections.length ? (
        <Note>{m(msg("No results"))}</Note>
      ) : null}
      <ActionRow
        icon="gearshape"
        title={m(msg("Manage environments"))}
        onPress={() => openAppLink({ kind: "settings", screen: { name: "Environments" } })}
      />
    </SettingsPage>
  );
}
