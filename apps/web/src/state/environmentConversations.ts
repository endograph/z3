import { useAtomValue } from "@effect/atom-react";
import { AVAILABLE_CONNECTION_STATE } from "@t3tools/client-runtime/connection";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  createEnvironmentConversationAtoms,
  type EnvironmentAvailability,
  environmentAvailability,
} from "@t3tools/client-runtime/state/conversations";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { shallow } from "zustand/shallow";

import { environmentCatalog } from "../connection/catalog";
import { environmentPresentations } from "./presentation";
import { environmentShell } from "./shell";
import { environmentThreadShells, multiplayerEnvironment } from "./threads";

const conversationsAtom = createEnvironmentConversationAtoms({
  stateAtom: multiplayerEnvironment.stateAtom,
  shells: environmentThreadShells,
});

export const useEnvironmentConversations = (environmentId: EnvironmentId) =>
  useAtomValue(conversationsAtom(environmentId));

const availabilitiesAtom = Atom.make((get) => {
  const availabilities = new Map<EnvironmentId, EnvironmentAvailability>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    availabilities.set(
      environmentId,
      environmentAvailability(
        get(environmentPresentations.connectionPhaseAtom(environmentId)),
        get(environmentShell.statusAtom(environmentId)),
        AsyncResult.getOrElse(
          get(environmentCatalog.stateAtom(environmentId)),
          () => AVAILABLE_CONNECTION_STATE,
        ),
      ),
    );
  }
  return availabilities;
}).pipe(
  Atom.withEquality(shallow<ReadonlyMap<EnvironmentId, EnvironmentAvailability>>),
  Atom.withLabel("web-environment-availabilities"),
);

/** Every environment this app uses, with how far what it shows from there is current. */
export const useEnvironmentAvailabilities = () => useAtomValue(availabilitiesAtom);

/** Undefined for an environment this app does not have or has turned off. */
export const useEnvironmentAvailability = (environmentId: EnvironmentId) =>
  useAtomValue(availabilitiesAtom, (availabilities) => availabilities.get(environmentId));
