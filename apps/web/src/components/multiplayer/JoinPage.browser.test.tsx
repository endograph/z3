import { expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render } from "../../../test/render";
import { JoinPage } from "./JoinPage";

it("hands the same invitation to Z3 without using it, and still allows joining here", async () => {
  const before = window.location.href;
  using _restore = {
    [Symbol.dispose]() {
      history.replaceState(history.state, "", before);
    },
  };
  history.replaceState(history.state, "", "#token=one%2Buse");
  using request = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      status: "invited",
      environmentId: "studio",
      environment: "Studio",
      owner: "Alex",
      name: "Sam",
      instructions: "",
      requiresApproval: true,
    }),
  );
  await using screen = await render(<JoinPage />);
  const open = screen.getByRole("link", { name: "Open in Z3" });
  await expect.element(open).toBeVisible();
  const url = new URL(open.element().getAttribute("href") ?? "");
  expect(url.protocol).toBe("z3:");
  expect(url.searchParams.get("invitation") ?? url.searchParams.get("pairingUrl")).toBe(
    `${location.origin}/join#token=one%2Buse`,
  );
  expect(request).toHaveBeenCalledTimes(1);
  await screen.getByRole("button", { name: "Join in browser", exact: true }).click();
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
});
