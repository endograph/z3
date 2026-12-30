import { OTHERS_CAN_READ, OTHERS_WILL_READ } from "@t3tools/client-runtime/state/thread-access";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react-native";
import { useMemo } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { multiplayerEnvironment } from "../../state/threads";
import { useThreadPeople } from "../../state/threadSharing";
import { SHARED_TINT_CLASS_NAME } from "./guestMessageStyle";

/**
 * Directly left of Send: whether others can read the thread, then the environment it runs in.
 * Neither is a button, which would crowd Send.
 */
export function ComposerThreadPlace(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly isDraft: boolean;
  readonly environmentLabel: string | null;
  readonly machineKind: EnvironmentMachineKind;
}) {
  const { environmentId, threadId, isDraft } = props;
  const m = useMessages();
  // A draft has no details to load, and nobody can be let into it yet.
  const threadRef = useMemo(
    () => (isDraft ? null : { environmentId, threadId }),
    [environmentId, isDraft, threadId],
  );
  const { people } = useThreadPeople(threadRef);
  const commons = useAtomValue(multiplayerEnvironment.stateAtom(environmentId));
  return (
    <View pointerEvents="none" className="shrink-0 flex-row items-center gap-1.5 px-1">
      {commons !== null || people.length > 0 ? (
        <View accessible accessibilityLabel={m(isDraft ? OTHERS_WILL_READ : OTHERS_CAN_READ)}>
          <SymbolView
            name="person.2"
            size={15}
            tintColorClassName={SHARED_TINT_CLASS_NAME}
            type="monochrome"
          />
        </View>
      ) : null}
      {props.environmentLabel === null ? null : (
        <View accessible accessibilityLabel={props.environmentLabel}>
          <SymbolView
            name={ENVIRONMENT_MACHINE_SYMBOLS[props.machineKind]}
            size={15}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
      )}
    </View>
  );
}
