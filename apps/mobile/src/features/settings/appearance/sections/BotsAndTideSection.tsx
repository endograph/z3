import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";

import { botsEnabledAtom, tideEnabledAtom } from "../../../../state/botsAndTide";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../../state/preferences";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";

/** Z3's own parts of the thread list, each of which can be off. */
export function BotsAndTideSection() {
  const gt = useGT();
  const ready = useAtomValue(mobilePreferencesAtom, AsyncResult.isSuccess);
  const botsEnabled = useAtomValue(botsEnabledAtom);
  const tideEnabled = useAtomValue(tideEnabledAtom);
  const save = useAtomCommand(saveMobilePreferences);
  return (
    <SettingsSection>
      <SettingsSwitchRow
        label={gt`Bots`}
        subtitle={gt`Keep bots in their own section. When off, they are listed with your other threads and keep running.`}
        disabled={!ready}
        value={botsEnabled}
        onValueChange={(value) => void save({ botsEnabled: value })}
      />
      <SettingsSwitchRow
        label={gt`Tide`}
        subtitle={gt`Show a strip at the right edge with the threads that run or need you. Pull it in to open the list.`}
        disabled={!ready}
        value={tideEnabled}
        onValueChange={(value) => void save({ tideEnabled: value })}
      />
    </SettingsSection>
  );
}
