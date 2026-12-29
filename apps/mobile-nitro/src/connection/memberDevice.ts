import {
  MemberDevice,
  openMemberCallback,
  secureMemberIdentity,
} from "@t3tools/client-runtime/member-enrollment";
import * as Layer from "effect/Layer";
import { t3Platform } from "../platform/native.ts";
import { platformFetch } from "../platform/globals.ts";

export const memberIdentity = secureMemberIdentity({
  read: async (key) => t3Platform().getSecureItem(key),
  write: async (key, value) => t3Platform().setSecureItem(key, value),
  random: () => new Uint8Array(t3Platform().randomBytes(32)),
});
export const deviceLayer = Layer.succeed(MemberDevice, {
  identity: memberIdentity,
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Fixed client product name sent to the external attester.
  label: "Z3-Mobile",
  callback: "z3://attest",
  fetch: platformFetch,
  attest: (url, challenge) =>
    openMemberCallback(url, (value) => t3Platform().openURL(value), challenge.nonce),
});
