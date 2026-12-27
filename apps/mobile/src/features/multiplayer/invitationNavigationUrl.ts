import { invitationLinks } from "@t3tools/client-runtime/member-link";
import Constants from "expo-constants";

const extra = Constants.expoConfig?.extra;
export const { forNavigation: invitationNavigationUrl } = invitationLinks(
  extra?.joinHost,
  extra?.sharedHost,
);
