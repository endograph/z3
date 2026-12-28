import type * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { sharedWithYouAtom } from "../../state/threadSharing.ts";
import { GroupedRow } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";

export type SharedWithYouRows = Atom.Type<typeof sharedWithYouAtom>;

export const sharedRowsEqual = (left: SharedWithYouRows, right: SharedWithYouRows) =>
  left.length === right.length &&
  left.every((row, index) => {
    const other = right[index]!;
    return (
      row.ref.environmentId === other.ref.environmentId &&
      row.ref.threadId === other.ref.threadId &&
      row.thread.title === other.thread.title &&
      row.environment === other.environment &&
      row.unread === other.unread
    );
  });

/** The threads other people let this person into, which stand in none of their own lists. */
export function SharedWithYou({ rows }: { readonly rows: SharedWithYouRows }) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <View layout={{ paddingLeft: 4, paddingRight: 4, paddingBottom: 8 }}>
      <Text
        fontSize={14}
        fontWeight="medium"
        color={theme.muted}
        layout={{ paddingLeft: 16, paddingTop: 8 }}
      >
        {m(msg("Shared with you"))}
      </Text>
      {rows.map(({ ref, thread, environment, unread }) => (
        <GroupedRow
          key={`${ref.environmentId}:${ref.threadId}`}
          icon="person.2"
          title={thread.title}
          subtitle={environment}
          {...(unread ? { detail: m(msg("Unread")) } : {})}
          onPress={() =>
            openAppLink({
              kind: "thread",
              environmentId: ref.environmentId,
              threadId: ref.threadId,
            })
          }
        />
      ))}
    </View>
  );
}
