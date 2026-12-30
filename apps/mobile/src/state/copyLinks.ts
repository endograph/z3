import { createCopyLinkAtoms } from "@t3tools/client-runtime/state/copy-links";
import type { CopyLinkWriter } from "@t3tools/client-runtime/thread-reference";
import {
  destinationDeepLink,
  destinationLink,
  parseOwnDestinationLink,
} from "@t3tools/shared/destinationLinks";
import Constants from "expo-constants";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "./atom-registry";
import { environmentPresentations } from "./presentation";
import { relayEnvironmentDiscovery } from "./relay";

const extra = Constants.expoConfig?.extra;
const linkHosts = [extra?.joinHost, extra?.sharedHost].flatMap((host: string | undefined) =>
  host ? [`https://${host}`] : [],
);

export const {
  addressesAtom: shareAddressesAtom,
  baseAtom: copyLinkBaseAtom,
  originsAtom: environmentOriginsAtom,
} = createCopyLinkAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  presentationAtom: environmentPresentations.presentationAtom,
  relayDiscoveryAtom: relayEnvironmentDiscovery.stateValueAtom,
  linkHost: extra?.joinHost,
});

/** The link to copy for a thread or environment, as things are now. */
export const writeCopyLink: CopyLinkWriter = (destination) =>
  destinationLink(destination, appAtomRegistry.get(copyLinkBaseAtom(destination.environmentId)));

export const readEnvironmentOrigins = () => appAtomRegistry.get(environmentOriginsAtom);

/**
 * The app link for a plain web link the system handed over, or null. Before the saved environments
 * load, only the hosts this build is registered for count.
 */
export function plainLinkNavigationUrl(url: string): string | null {
  const destination = parseOwnDestinationLink(url, [...linkHosts, ...readEnvironmentOrigins()]);
  return destination && destinationDeepLink(destination);
}
