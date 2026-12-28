import { memberLinkHosts } from "@t3tools/client-runtime/member-link";
import Constants from "expo-constants";

const extra = Constants.expoConfig?.extra;
export const {
  forServer: serverPairingUrl,
  forSharing: sharedPairingUrl,
  intoCommons: commonsPairingUrl,
} = memberLinkHosts(extra?.joinHost, extra?.sharedHost);

/** Opens a link into a commons on the pairing form, which waits for its person. */
export function pairingNavigationUrl(url: string): string {
  const pairingUrl = commonsPairingUrl(url);
  return pairingUrl === null
    ? url
    : `z3://connections/new?mode=direct&pairingUrl=${encodeURIComponent(pairingUrl)}`;
}
