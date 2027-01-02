import { expect, it } from "vite-plus/test";

import { isAppSignInCallback, isSignInReturn, SIGN_IN_CALLBACK } from "./signInCallback.ts";

// z3/scripts/tests/test_z3_installer.py checks a build with another name.
it("returns to Z3 in a build without a name", () => {
  expect(SIGN_IN_CALLBACK).toBe("z3://attest");
});

it("knows its own return in any spelling, with or without what it brings", () => {
  for (const url of ["z3://attest", "z3://attest/", "Z3://Attest#code=a", "z3://attest?code=a"])
    expect(isSignInReturn(url), url).toBe(true);
  for (const url of ["z3://attests", "z3://attest.example.com", "z3://pair", "https://attest"])
    expect(isSignInReturn(url), url).toBe(false);
});

it("takes an installed app's own address and nothing a website could answer", () => {
  for (const callback of ["z3://attest", "acme-desk://attest", "app2://attest"])
    expect(isAppSignInCallback(callback), callback).toBe(true);
  for (const callback of [
    ...(
      "http https ws wss file ftp javascript data blob about mailto intent vbscript view-source " +
      "content tel sms magnet matrix webcal web xmpp chrome-extension googlechrome microsoft-edge " +
      "ms-settings x-safari-https itms-services shortcuts cabal dat did doi dweb hyper ipfs ipns ssb payto"
    )
      .split(" ")
      .map((scheme) => `${scheme}://attest`),
    "https://acme.example.com/attest",
    "web+acme://attest",
    "ACME://attest",
    "Acme-Desk://attest",
    "acme-desk://ATTEST",
    "acme-desk:attest",
    "acme-desk:/attest",
    "acme-desk:///attest",
    "acme-desk://attest/",
    "acme-desk://attest/more",
    "acme-desk://attest?to=https://evil.example.com",
    "acme-desk://attest#pass=a",
    "acme-desk://attest:443",
    "acme-desk://user:pass@attest",
    "acme-desk://attest@evil.example.com",
    "acme-desk://attest.example.com",
    "acme-desk://other",
    "acme-desk://attest\n",
    " acme-desk://attest",
    "acme-desk\t://attest",
    "acme desk://attest",
    "acme;https://attest",
    "acme.desk://attest",
    "аcme://attest",
    "1acme://attest",
    "-acme://attest",
    "a://attest",
    `${"a".repeat(41)}://attest`,
    "://attest",
    "",
  ])
    expect(isAppSignInCallback(callback), callback).toBe(false);
});
