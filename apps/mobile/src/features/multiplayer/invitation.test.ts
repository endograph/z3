import { describe, expect, it } from "vite-plus/test";

import { extractPairingUrlFromQrPayload, parsePairingUrl } from "../connection/pairing";
import { parseInvitation } from "./invitation";

const address = "https://work.example/join#token=abc123";
const invitation = { origin: "https://work.example", token: "abc123" };

describe("parseInvitation", () => {
  it("reads the environment's own address, pasted or scanned", () => {
    expect(parseInvitation(`  ${address}\n`)).toEqual(invitation);
    expect(parseInvitation("http://192.0.2.4:3773/join/#token=abc123")).toEqual({
      origin: "http://192.0.2.4:3773",
      token: "abc123",
    });
  });

  it("reads the app's own link in every build's scheme", () => {
    for (const scheme of ["z3", "t3code", "t3code-dev"]) {
      expect(parseInvitation(`${scheme}://join?invitation=${encodeURIComponent(address)}`)).toEqual(
        invitation,
      );
    }
  });

  it("leaves pairing links and addresses to pairing", () => {
    for (const link of [
      "",
      "192.0.2.4:3773",
      "https://work.example/pair#token=abc123",
      "https://work.example/#token=abc123",
      `t3code://pair?pairingUrl=${encodeURIComponent("https://work.example/pair#token=abc123")}`,
    ]) {
      expect(parseInvitation(link)).toBeNull();
    }
    expect(
      parsePairingUrl(extractPairingUrlFromQrPayload("https://work.example/pair#token=abc123")),
    ).toEqual({ host: "https://work.example", code: "abc123" });
  });

  it("refuses an invitation without a token or on another kind of address", () => {
    expect(parseInvitation("https://work.example/join")).toBeNull();
    expect(parseInvitation("z3://join?invitation=")).toBeNull();
    expect(
      parseInvitation(`z3://join?invitation=${encodeURIComponent("file:///join#token=abc")}`),
    ).toBeNull();
  });
});
