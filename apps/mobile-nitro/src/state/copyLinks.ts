import { createCopyLinkAtoms } from "@t3tools/client-runtime/state/copy-links";
import {
  type CopyLinkWriter,
  LINK_COPIED,
  LINK_COPIED_NOTE,
} from "@t3tools/client-runtime/thread-reference";
import { destinationLink, type LinkDestination } from "@t3tools/shared/destinationLinks";

import { m } from "../i18n/messages.ts";
import { copyText, showToast } from "../ui/uikit.ts";
import { relayEnvironmentDiscovery } from "./cloud.ts";
import { environmentCatalog, environmentPresentations } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";

declare const __Z3_JOIN_HOST__: string | undefined;
declare const __Z3_SHARED_HOST__: string | undefined;

const joinHost = typeof __Z3_JOIN_HOST__ === "undefined" ? "" : __Z3_JOIN_HOST__;
const sharedHost = typeof __Z3_SHARED_HOST__ === "undefined" ? "" : __Z3_SHARED_HOST__;

/** Where this build's own links live. */
export const LINK_ORIGINS: ReadonlyArray<string> = [joinHost, sharedHost].flatMap((host) =>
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
  linkHost: joinHost || undefined,
});

/** The link to copy for a thread or environment, as things are now. */
export const writeCopyLink: CopyLinkWriter = (destination) =>
  destinationLink(destination, appAtomRegistry.get(copyLinkBaseAtom(destination.environmentId)));

export const readEnvironmentOrigins = () => appAtomRegistry.get(environmentOriginsAtom);

/** Says what was copied, on its own lines, and hides by itself. */
export function showCopied(...lines: ReadonlyArray<string>): void {
  const dismiss = showToast({
    message: lines.join("\n"),
    actionTitle: "",
    onAction: () => {},
    onDismiss: () => {},
  });
  setTimeout(dismiss, lines.length > 1 ? 4_000 : 2_500);
}

/** Copies a plain link and says whom it opens for. */
export function copyDestinationLink(destination: LinkDestination): void {
  copyText(writeCopyLink(destination));
  showCopied(m(LINK_COPIED), m(LINK_COPIED_NOTE));
}
