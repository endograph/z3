import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";

export const THREAD_PLACE_SIZE = 18;
export const THREAD_PLACE_RESERVE = 6 + THREAD_PLACE_SIZE;

export function ComposerThreadPlace(props: {
  readonly environmentLabel: string | null;
  readonly machineKind: EnvironmentMachineKind;
}) {
  if (props.environmentLabel === null) return null;
  return (
    <View accessible accessibilityLabel={props.environmentLabel} pointerEvents="none">
      <SymbolView
        name={ENVIRONMENT_MACHINE_SYMBOLS[props.machineKind]}
        size={THREAD_PLACE_SIZE}
        tintColorClassName="accent-icon-muted"
        type="monochrome"
      />
    </View>
  );
}
