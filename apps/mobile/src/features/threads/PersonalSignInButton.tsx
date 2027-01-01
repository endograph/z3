import { addToCommonsLabel } from "@t3tools/client-runtime/provider-instance-settings";
import { providerNames } from "@t3tools/client-runtime/provider-sign-in";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { Button } from "../../components/ui/Button";
import { openSettings } from "../settings/settings-navigation";

/** Leads to where someone in a commons signs in to their own account of a coding agent. */
export function PersonalSignInButton(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  /** It has to be installed there first. */
  readonly isMissing?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { provider } = props;
  return (
    <Button
      size="compact"
      leading={<ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={18} />}
      label={
        props.isMissing
          ? m(addToCommonsLabel(provider, providerNames(provider).name))
          : gt`Sign in to ${{ provider: providerNames(provider).name }}`
      }
      onPress={() =>
        openSettings(navigation, "SettingsProvider", {
          environmentId: props.environmentId,
          instanceId: provider.instanceId,
        })
      }
    />
  );
}
