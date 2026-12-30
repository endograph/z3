import { useAtomValue } from "@effect/atom-react";
import { MACHINE_SYMBOLS } from "@t3tools/client-runtime/machine-symbols";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { Text, View } from "nitro-ui-renderer";

import { environmentPresentations } from "../../state/environments.ts";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";

const SIZE = 18;
export const THREAD_PLACE_RESERVE = 6 + SIZE;
const ICON_LAYOUT = { width: SIZE, height: SIZE } as const;
const LABEL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;

/** The environment the composer's thread runs in. */
export function ComposerThreadPlace(props: {
  readonly environmentId: EnvironmentId;
  /** The icon centers on a first line this tall. */
  readonly lineHeight: number;
}) {
  const { lineHeight } = props;
  const theme = useTheme();
  const presentation = useAtomValue(environmentPresentations.presentationAtom(props.environmentId));
  if (presentation === null) return null;
  const environment = presentation.entry.target.label;
  const iconTop = (lineHeight - SIZE) / 2;
  return (
    <View layout={{ width: THREAD_PLACE_RESERVE, paddingLeft: 6, paddingTop: iconTop }}>
      <View layout={ICON_LAYOUT}>
        <Icon
          name={MACHINE_SYMBOLS[resolveEnvironmentMachineKind(presentation.serverConfig)]}
          size={SIZE}
          color={theme.iconMuted}
        />
        {/* A Nitro View takes no accessibility label, so clear text over the icon carries it. */}
        <Text fontSize={12} numberOfLines={1} iosRenderer="label" color="#00000000" layout={LABEL}>
          {environment}
        </Text>
      </View>
    </View>
  );
}
