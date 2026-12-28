import { invitationLinks } from "@t3tools/client-runtime/member-link";

export const { read: readInvitationUrl, forSharing: shareInvitationUrl } = invitationLinks(
  import.meta.env.VITE_Z3_JOIN_HOST,
  import.meta.env.VITE_Z3_SHARED_HOST,
);
