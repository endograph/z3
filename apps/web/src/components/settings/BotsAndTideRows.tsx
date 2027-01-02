import { useGT } from "gt-react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { isMacPlatform } from "../../lib/utils";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Z3's own parts of the sidebar, each of which can be off. */
export function BotsAndTideRows() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const botsEnabled = useClientSettings((settings) => settings.botsEnabled);
  const tideEnabled = useClientSettings((settings) => settings.tideEnabled);
  const shortcut = isMacPlatform(navigator.platform) ? "⌘/" : "Ctrl+/";
  return (
    <>
      <SettingsRow
        {...searchableSetting("bots")}
        devicePreference
        description={gt`Keep bots in their own section. When off, they are listed with your other threads and keep running.`}
        control={
          <Switch
            checked={botsEnabled}
            onCheckedChange={(checked) =>
              void updateClientSettings({ botsEnabled: Boolean(checked) })
            }
            aria-label={gt`Bots`}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("tide")}
        devicePreference
        description={gt`Show a strip at the right edge with the threads that run or need you. Click it or press ${{ shortcut }} to open the list.`}
        control={
          <Switch
            checked={tideEnabled}
            onCheckedChange={(checked) =>
              void updateClientSettings({ tideEnabled: Boolean(checked) })
            }
            aria-label={gt`Tide`}
          />
        }
      />
    </>
  );
}
