import { type Invitation, readInvitationUrl } from "@t3tools/client-runtime/member-link";

const INVITATION_PARAM = "invitation";
const JOIN_LINK = /^[a-z][a-z\d+.-]*:\/{2,3}join\/?\?/i;

/**
 * The invitation in a pasted, scanned or opened link: the environment's own address, or this
 * app's `<scheme>://join?invitation=<that address, encoded>`. Null for everything else, which
 * stays a pairing link.
 */
export function parseInvitation(value: string): Invitation | null {
  const link = value.trim();
  if (JOIN_LINK.test(link)) {
    const query = link.slice(link.indexOf("?") + 1).split("#")[0];
    const address = new URLSearchParams(query).get(INVITATION_PARAM);
    if (address !== null) return readInvitationUrl(address);
  }
  return readInvitationUrl(link);
}
