import { memberPqcSigner } from "@t3tools/shared/memberPqc";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

it("takes a finished sign-in out of the links that wait, also one wrapped as a pairing link", async () => {
  const { spki } = memberPqcSigner(Buffer.alloc(32, 3).toString("base64url"));
  const key = Buffer.from(spki).toString("base64");
  let open = (_url: string) => {};
  const webLinks = {
    onOpen: (listener: typeof open) => {
      open = listener;
      return () => {};
    },
    setReady: async () => {},
  };
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  vi.stubEnv("T3CODE_BETA_PASS_ISSUER", "https://auth.example.com");
  vi.stubEnv(
    "T3CODE_BETA_PASS_PUBLIC_KEYS",
    `-----BEGIN PUBLIC KEY-----\n${key}\n-----END PUBLIC KEY-----`,
  );
  vi.stubGlobal("window", { desktopBridge: { webLinks } });
  const { holdLinks, takeHeldLinks } = await import("./betaPass");
  holdLinks();
  const wrap = (url: string) => `t3code://pair?pairingUrl=${encodeURIComponent(url)}`;
  const invitation = wrap("https://box.example.com/pair#token=ABC&shared=1");
  open(wrap("z3://attest#pass=a&renewal=b&nonce=c"));
  open("z3://attest#pass=a&renewal=b&nonce=d");
  open(invitation);
  expect(takeHeldLinks()).toEqual([invitation]);
});
