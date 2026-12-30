import {
  acceptMemberCallback,
  MemberDevice,
  openMemberCallback,
  secureMemberIdentity,
} from "@t3tools/client-runtime/member-enrollment";
import * as Layer from "effect/Layer";
import { Platform } from "nitro-ui-core";
import { t3Platform } from "../platform/native.ts";
import { betaPass } from "./betaPass.ts";

export const memberIdentity = secureMemberIdentity({
  read: async (key) => t3Platform().getSecureItem(key),
  write: async (key, value) => t3Platform().setSecureItem(key, value),
  random: () => new Uint8Array(t3Platform().randomBytes(32)),
});

async function openAttestation(url: string) {
  const link = await t3Platform().openAuthURL(url, "z3");
  if (link !== undefined) acceptMemberCallback(link);
  else if (Platform.OS === "ios") throw new Error("Cancelled");
}

export const deviceLayer = Layer.succeed(MemberDevice, {
  identity: memberIdentity,
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Fixed client product name sent to the external attester.
  label: "Z3-Mobile",
  callback: "z3://attest",
  fetch: betaPass.fetch,
  attest: (url, challenge) => openMemberCallback(url, openAttestation, challenge.nonce),
});
