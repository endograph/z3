import { useAtomValue } from "@effect/atom-react";
import { MACHINE_SYMBOLS } from "@t3tools/client-runtime/machine-symbols";
import { OTHERS_CAN_READ, OTHERS_WILL_READ } from "@t3tools/client-runtime/state/thread-access";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";

const SIZE = 18;
const BADGE_SIZE = 13;
/** What the text gives up at its end: a gap, the icon and its badge's overhang, 6 pt each side. */
export const THREAD_PLACE_RESERVE = 6 + SIZE + 6;

// The corner the badge takes from the machine icon.
const NOTCH_WIDTH = 8;
const NOTCH_HEIGHT = 9;
const ICON_LAYOUT = { width: SIZE, height: SIZE } as const;
const TOP_CLIP = { width: SIZE, height: SIZE - NOTCH_HEIGHT, overflow: "hidden" } as const;
const BOTTOM_CLIP = {
  width: SIZE - NOTCH_WIDTH,
  height: NOTCH_HEIGHT,
  overflow: "hidden",
} as const;
const TOP_ICON = { position: "absolute", left: 0, top: 0 } as const;
const BOTTOM_ICON = { position: "absolute", left: 0, top: NOTCH_HEIGHT - SIZE } as const;
const LABEL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;

/** The environment the composer's thread runs in, with a badge when others can read the thread. */
export function ComposerThreadPlace(props: {
  readonly environmentId: EnvironmentId;
  readonly isShared: boolean;
  readonly isDraft: boolean;
  /** The icon centers on a first line this tall. */
  readonly lineHeight: number;
}) {
  const { isShared, lineHeight } = props;
  const theme = useTheme();
  const m = useMessages();
  const presentation = useAtomValue(environmentPresentations.presentationAtom(props.environmentId));
  if (presentation === null) return null;
  const environment = presentation.entry.target.label;
  const iconTop = (lineHeight - SIZE) / 2;
  const icon = (
    <Icon
      name={MACHINE_SYMBOLS[resolveEnvironmentMachineKind(presentation.serverConfig)]}
      size={SIZE}
      color={theme.iconMuted}
    />
  );
  return (
    <View layout={{ width: THREAD_PLACE_RESERVE, paddingLeft: 6, paddingTop: iconTop }}>
      <View layout={ICON_LAYOUT}>
        {/* The composer is glass, so no patch color would match it: the icon is drawn around the badge. */}
        {isShared ? (
          <>
            <View layout={TOP_CLIP}>
              <View layout={TOP_ICON}>{icon}</View>
            </View>
            <View layout={BOTTOM_CLIP}>
              <View layout={BOTTOM_ICON}>{icon}</View>
            </View>
          </>
        ) : (
          icon
        )}
        {/* A Nitro View takes no accessibility label, so clear text over the icon carries it. */}
        <Text fontSize={12} numberOfLines={1} iosRenderer="label" color="#00000000" layout={LABEL}>
          {isShared
            ? `${environment} · ${m(props.isDraft ? OTHERS_WILL_READ : OTHERS_CAN_READ)}`
            : environment}
        </Text>
      </View>
      {isShared ? (
        <View layout={{ position: "absolute", right: 0, top: iconTop + SIZE + 5 - BADGE_SIZE }}>
          <Icon name="person.2" size={BADGE_SIZE} color={theme.request} />
        </View>
      ) : null}
    </View>
  );
}
