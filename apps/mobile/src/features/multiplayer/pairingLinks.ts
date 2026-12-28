import { isMemberPairingUrl, memberLinkHosts } from "@t3tools/client-runtime/member-link";
import { readPairingAppLink } from "@t3tools/shared/remote";
import Constants from "expo-constants";

const extra = Constants.expoConfig?.extra;
export const { forServer: serverPairingUrl, forSharing: sharedPairingUrl } = memberLinkHosts(
  extra?.joinHost,
  extra?.sharedHost,
);

/** The commons's own address of a link that leads into one, or null for any other link. */
export function commonsPairingUrl(url: string): string | null {
  // This app's own scheme, on the link that every T3 Code app opens.
  const appLink = url.replace(/^z3:/i, "t3code:");
  const pairingUrl = serverPairingUrl(readPairingAppLink(appLink) ?? url);
  return isMemberPairingUrl(pairingUrl) ? pairingUrl : null;
}

/** Opens a link into a commons on the pairing form, which waits for its person. */
export function pairingNavigationUrl(url: string): string {
  const pairingUrl = commonsPairingUrl(url);
  return pairingUrl === null
    ? url
    : `z3://connections/new?mode=direct&pairingUrl=${encodeURIComponent(pairingUrl)}`;
}
