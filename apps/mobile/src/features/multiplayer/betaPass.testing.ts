import { makeBetaPass } from "@t3tools/client-runtime/beta-pass";
import { makeBetaSignIn } from "@t3tools/client-runtime/beta-sign-in";
import { vi } from "vite-plus/test";

/** Every request passes through the gate, whose native modules most tests do not have. */
vi.mock("./betaPass", () => {
  const betaPass = makeBetaPass({
    issuer: "",
    publicKeys: "",
    storage: { read: async () => null, write: async () => {} },
    signer: () => Promise.reject(new Error("off")),
    random: () => new Uint8Array(32),
    device: "test",
    open: () => {},
    fetch: (input, init) => globalThis.fetch(input, init),
  });
  return { betaPass, betaSignIn: makeBetaSignIn(betaPass) };
});
