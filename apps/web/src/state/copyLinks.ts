import { createCopyLinkAtoms } from "@t3tools/client-runtime/state/copy-links";
import type { CopyLinkWriter } from "@t3tools/client-runtime/thread-reference";
import { destinationLink } from "@t3tools/shared/destinationLinks";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { configuredHostedAppUrl } from "../hostedPairing";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { relayEnvironmentDiscovery } from "./relay";

export const {
  addressesAtom: shareAddressesAtom,
  baseAtom: copyLinkBaseAtom,
  originsAtom: environmentOriginsAtom,
} = createCopyLinkAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  presentationAtom: environmentPresentations.presentationAtom,
  relayDiscoveryAtom: relayEnvironmentDiscovery.stateValueAtom,
  linkHost: import.meta.env.VITE_Z3_JOIN_HOST,
  servedAtom: Atom.make((get) => {
    const environmentId = get(primaryEnvironmentIdAtom);
    const { origin, protocol } = window.location;
    return environmentId !== null && protocol.startsWith("http") ? { environmentId, origin } : null;
  }),
});

/** The link to copy for a thread or environment, as things are now. */
export const writeCopyLink: CopyLinkWriter = (destination) =>
  destinationLink(
    destination,
    appAtomRegistry.get(copyLinkBaseAtom(destination.environmentId)),
    configuredHostedAppUrl(),
  );
