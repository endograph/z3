import { useAtomValue } from "@effect/atom-react";
import { AVAILABLE_CONNECTION_STATE } from "@t3tools/client-runtime/connection";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  createEnvironmentPageAtoms,
  type EnvironmentAvailability,
  environmentAvailability,
} from "@t3tools/client-runtime/state/environment-page";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { shallow } from "zustand/shallow";

import { environmentCatalog } from "../connection/catalog";
import { accessEndedAtom } from "./multiplayer";
import { environmentPresentations } from "./presentation";
import { environmentShell } from "./shell";
import { environmentThreadShells, multiplayerEnvironment, threadFollows } from "./threads";

const rowsAtom = createEnvironmentPageAtoms({
  multiplayerAtom: multiplayerEnvironment.stateAtom,
  graphAtom: threadFollows.graphAtom,
  shells: environmentThreadShells,
});

export const useEnvironmentPageRows = (environmentId: EnvironmentId) =>
  useAtomValue(rowsAtom(environmentId));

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
        get(accessEndedAtom(environmentId)),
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
