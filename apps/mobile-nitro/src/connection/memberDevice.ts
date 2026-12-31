import { signInPrompt } from "@t3tools/client-runtime/email-rule";
import {
  acceptMemberCallback,
  MemberDevice,
  openMemberCallback,
  secureMemberIdentity,
} from "@t3tools/client-runtime/member-enrollment";
import { SIGN_IN_CALLBACK, SIGN_IN_SCHEME } from "@t3tools/shared/signInCallback";
import * as Layer from "effect/Layer";
import { Platform } from "nitro-ui-core";
import { m } from "../i18n/messages.ts";
import { t3Platform } from "../platform/native.ts";
import { confirm } from "../ui/uikit.ts";
import { betaPass } from "./betaPass.ts";

export const memberIdentity = secureMemberIdentity({
  read: async (key) => t3Platform().getSecureItem(key),
  write: async (key, value) => t3Platform().setSecureItem(key, value),
  random: () => new Uint8Array(t3Platform().randomBytes(32)),
});

async function openAttestation(url: string) {
  const link = await t3Platform().openAuthURL(url, SIGN_IN_SCHEME);
  if (link !== undefined) acceptMemberCallback(link);
  // The page is closed by now. This changes nothing for a sign-in that just finished.
  if (Platform.OS === "ios") throw new Error("Cancelled");
}

export const deviceLayer = Layer.succeed(MemberDevice, {
  identity: memberIdentity,
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Fixed client product name sent to the external attester.
  label: "Z3-Mobile",
  callback: SIGN_IN_CALLBACK,
  fetch: betaPass.fetch,
  ask: (service) => {
    const { title, detail, confirm: confirmText } = signInPrompt(service, m);
    return confirm({ title, message: detail, confirmText });
  },
  attest: (url, challenge) => openMemberCallback(url, openAttestation, challenge),
});
