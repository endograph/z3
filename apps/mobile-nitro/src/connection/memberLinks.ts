import { memberLinkHosts } from "@t3tools/client-runtime/member-link";

declare const __Z3_JOIN_HOST__: string;
declare const __Z3_SHARED_HOST__: string;

export const { invitation, forServer } = memberLinkHosts(
  typeof __Z3_JOIN_HOST__ === "undefined" ? undefined : __Z3_JOIN_HOST__,
  typeof __Z3_SHARED_HOST__ === "undefined" ? undefined : __Z3_SHARED_HOST__,
);
