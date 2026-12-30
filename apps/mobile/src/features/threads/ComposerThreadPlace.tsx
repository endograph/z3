import { OTHERS_CAN_READ, OTHERS_WILL_READ } from "@t3tools/client-runtime/state/thread-access";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react-native";
import { useMemo } from "react";
import { View, type ViewStyle } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { multiplayerEnvironment } from "../../state/threads";
import { useThreadPeople } from "../../state/threadSharing";
import { SHARED_TINT_CLASS_NAME } from "./guestMessageStyle";

export const THREAD_PLACE_SIZE = 18;
const BADGE_OVERHANG = 6;
/** What the text gives up at its end: a gap, the icon and its badge's overhang. */
export const THREAD_PLACE_RESERVE = 6 + THREAD_PLACE_SIZE + BADGE_OVERHANG;

// The corner the badge takes from the machine icon.
const NOTCH_WIDTH = 8;
const NOTCH_HEIGHT = 9;
const FULL_CLIP: ViewStyle = { width: THREAD_PLACE_SIZE, height: THREAD_PLACE_SIZE };
const NOTCHED_CLIPS: ReadonlyArray<ViewStyle> = [
  { width: THREAD_PLACE_SIZE, height: THREAD_PLACE_SIZE - NOTCH_HEIGHT },
  { width: THREAD_PLACE_SIZE - NOTCH_WIDTH, height: NOTCH_HEIGHT },
];

/** The environment the composer's thread runs in, with a badge when others can read the thread. */
export function ComposerThreadPlace(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly isDraft: boolean;
  readonly environmentLabel: string | null;
  readonly machineKind: EnvironmentMachineKind;
}) {
  const { environmentId, threadId, isDraft, environmentLabel } = props;
  const m = useMessages();
  // A draft has no details to load, and nobody can be let into it yet.
  const threadRef = useMemo(
    () => (isDraft ? null : { environmentId, threadId }),
    [environmentId, isDraft, threadId],
  );
  const { people } = useThreadPeople(threadRef);
  const commons = useAtomValue(multiplayerEnvironment.stateAtom(environmentId));
  if (environmentLabel === null) return null;
  const isShared = commons !== null || people.length > 0;
  // The composer is glass, so no patch color would match it: the icon is drawn around the badge.
  const clips = isShared ? NOTCHED_CLIPS : [FULL_CLIP];
  return (
    <View
      accessible
      accessibilityLabel={
        isShared
          ? `${environmentLabel} · ${m(isDraft ? OTHERS_WILL_READ : OTHERS_CAN_READ)}`
          : environmentLabel
      }
      pointerEvents="none"
      style={FULL_CLIP}
    >
      {clips.map((clip, index) => (
        <View key={index === 0 ? "top" : "bottom"} className="overflow-hidden" style={clip}>
          <View
            className="absolute"
            style={{ start: 0, top: index === 0 ? 0 : NOTCH_HEIGHT - THREAD_PLACE_SIZE }}
          >
            <SymbolView
              name={ENVIRONMENT_MACHINE_SYMBOLS[props.machineKind]}
              size={THREAD_PLACE_SIZE}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </View>
        </View>
      ))}
      {isShared ? (
        <View className="absolute" style={{ end: -BADGE_OVERHANG, bottom: -5 }}>
          <SymbolView
            name="person.2"
            size={13}
            tintColorClassName={SHARED_TINT_CLASS_NAME}
            type="monochrome"
            weight="semibold"
          />
        </View>
      ) : null}
    </View>
  );
}
