import { useAtomValue } from "@effect/atom-react";
import { useRoute } from "nitro-ui-navigation";
import {
  createMemberProfile,
  watchingLabel,
  type MemberProfileRef,
} from "@t3tools/client-runtime/state/thread-watches";
import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages.ts";
import { connectedEnvironmentIdsAtom } from "../../state/threadList.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { multiplayerEnvironment } from "../../state/multiplayer.ts";
import { threadWatches } from "../../state/threadWatches.ts";
import { follows } from "../../state/threadSharing.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { SettingsPage } from "../settings/controls.tsx";
const profileAtom = createMemberProfile({
  connectedEnvironmentIdsAtom,
  ...multiplayerEnvironment,
  graphAtom: follows.graphAtom,
  shellAtom: environmentThreadShells.visibleThreadShellAtom,
  watches: threadWatches.rowsAtom,
});
export function MemberProfileScreen() {
  const m = useMessages();
  const person = useAtomValue(profileAtom(useRoute().params as MemberProfileRef));
  const groups = person
    ? ([
        [m(watchingLabel), person.watching],
        [m(msg("Followed threads")), person.links],
        [m(msg("Shared threads")), person.shared],
      ] as const)
    : [];
  return (
    <>
      <NavigationBar title={{ text: person?.handle ?? m(msg("People")) }} />
      <SettingsPage>
        {groups.map(([title, items]) => (
          <GroupedSection key={title} title={title + " · " + items.length}>
            {items.map((row) => (
              <GroupedRow
                key={row.key}
                title={row.title || m(msg("Untitled thread"))}
                {...("detail" in row ? { subtitle: "↳ " + row.detail } : {})}
                onPress={() => openAppLink({ kind: "thread", ...row.ref })}
              />
            ))}
          </GroupedSection>
        ))}
      </SettingsPage>
    </>
  );
}
