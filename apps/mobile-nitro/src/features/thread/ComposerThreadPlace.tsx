import { useAtomValue } from "@effect/atom-react";
import { MACHINE_SYMBOLS } from "@t3tools/client-runtime/machine-symbols";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { View } from "nitro-ui-renderer";

import { environmentPresentations } from "../../state/environments.ts";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";

const LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  flexShrink: 0,
  gap: 6,
  marginLeft: 4,
  marginRight: 4,
} as const;

/**
 * Directly left of Send: whether others can read the thread, then the environment it runs in.
 * Neither is a button, which would crowd Send.
 */
export function ComposerThreadPlace(props: {
  readonly environmentId: EnvironmentId;
  readonly isShared: boolean;
}) {
  const theme = useTheme();
  const machine = useAtomValue(
    environmentPresentations.presentationAtom(props.environmentId),
    (presentation) =>
      presentation === null ? null : resolveEnvironmentMachineKind(presentation.serverConfig),
  );
  return (
    <View isUserInteractionEnabled={false} layout={LAYOUT}>
      {props.isShared ? <Icon name="person.2" size={15} color={theme.request} /> : null}
      {machine === null ? null : (
        <Icon name={MACHINE_SYMBOLS[machine]} size={15} color={theme.iconMuted} />
      )}
    </View>
  );
}
