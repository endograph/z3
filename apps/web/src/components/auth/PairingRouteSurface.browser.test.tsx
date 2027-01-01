import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  connect: vi.fn(),
  submit: vi.fn(() => Promise.resolve()),
  token: null as string | null,
  loopback: false,
}));

vi.mock("../../connection/onboarding", () => ({ connectPairing: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.connect }));
vi.mock("../../environments/primary", () => ({
  isPairingCredentialRejected: () => false,
  peekPairingTokenFromUrl: () => state.token,
  stripPairingTokenFromUrl: () => undefined,
  submitServerAuthCredential: state.submit,
}));
vi.mock("../../environments/primary/target", () => ({ isLoopbackHostname: () => state.loopback }));
vi.mock("../multiplayer/z3App", async (original) => ({
  ...(await original<typeof import("../multiplayer/z3App")>()),
  readClientOs: () => "macOS",
}));
vi.mock("../../hostedPairing", () => ({
  readHostedPairingRequest: () => ({ host: "backend.example.com", token: "one-time", label: "" }),
}));

import { HostedPairingRouteSurface, PairingRouteSurface } from "./PairingRouteSurface";

it("sends a link's pairing token only after the user confirms the backend", async () => {
  state.connect.mockReset();
  state.connect.mockResolvedValue(AsyncResult.success(undefined));
  await using screen = await render(<HostedPairingRouteSurface />);

  await expect.element(screen.getByText("https://backend.example.com")).toBeVisible();
  expect(state.connect).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Add backend" }).click();
  await vi.waitFor(() =>
    expect(state.connect).toHaveBeenCalledExactlyOnceWith({
      host: "backend.example.com",
      pairingCode: "one-time",
    }),
  );
});

const pairingPage = (onAuthenticated: () => void) => (
  <PairingRouteSurface
    auth={{
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session",
    }}
    onAuthenticated={onAuthenticated}
  />
);

it("uses up an environment's link only once the browser is chosen over the app", async () => {
  state.token = "ONETIME";
  state.loopback = false;
  state.submit.mockClear();
  const onAuthenticated = vi.fn();
  await using screen = await render(pairingPage(onAuthenticated));

  await expect.element(screen.getByText("Open in Z3")).toBeVisible();
  expect(state.submit).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Continue in browser" }).click();
  await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());
  expect(state.submit).toHaveBeenCalledExactlyOnceWith("ONETIME");
});

it("signs in right away on the machine itself", async () => {
  state.token = "ONETIME";
  state.loopback = true;
  state.submit.mockClear();
  const onAuthenticated = vi.fn();
  await using _screen = await render(pairingPage(onAuthenticated));

  await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());
  expect(state.submit).toHaveBeenCalledExactlyOnceWith("ONETIME");
});
