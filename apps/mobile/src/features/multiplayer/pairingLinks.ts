import { memberLinkHosts } from "@t3tools/client-runtime/member-link";
import Constants from "expo-constants";

const extra = Constants.expoConfig?.extra;
export const {
  forServer: serverPairingUrl,
  forSharing: sharedPairingUrl,
  invitation: invitationUrl,
} = memberLinkHosts(extra?.joinHost, extra?.sharedHost);

/** Opens an invitation, to a commons or a thread, on the pairing form, which waits for its person. */
export function pairingNavigationUrl(url: string): string {
  const pairingUrl = invitationUrl(url);
  return pairingUrl === null
    ? url
    : `z3://connections/new?mode=direct&pairingUrl=${encodeURIComponent(pairingUrl)}`;
}
