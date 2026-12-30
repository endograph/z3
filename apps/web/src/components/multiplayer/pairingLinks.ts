import { memberLinkHosts } from "@t3tools/client-runtime/member-link";

export const { forSharing: sharedPairingUrl, forServer: serverPairingUrl } = memberLinkHosts(
  import.meta.env.VITE_Z3_JOIN_HOST,
  import.meta.env.VITE_Z3_SHARED_HOST,
);
