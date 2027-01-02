import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { mobilePreferencesAtom } from "./preferences";

/** Whether bots get their own section. On until the preferences are read, as for nearly everyone. */
export const botsEnabledAtom = Atom.make((get) => {
  const preferences = get(mobilePreferencesAtom);
  return !AsyncResult.isSuccess(preferences) || preferences.value.botsEnabled !== false;
});

/** Whether Tide shows. Off until the preferences are read, so it never flashes in and out. */
export const tideEnabledAtom = Atom.make((get) => {
  const preferences = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) && preferences.value.tideEnabled !== false;
});
