import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { startThreadOverlayRetention } from "~/appInit";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("keeps the connections of a thread that is not open on screen", async () => {
  const threads = ["thread-a", "thread-b", "thread-c"].map((id) => threadWithHistory(id, 1));
  using _environment = installFakeEnvironment(threads);
  using _follows = answerRpc(WS_METHODS.threadFollowsSubscribe, () =>
    Stream.concat(
      Stream.make({
        type: "states",
        follows: [
          { threadId: "thread-b", sourceThreadId: "thread-c", act: false, status: "active" },
        ],
        budgets: [],
      }),
      Stream.never,
    ),
  );
  await page.viewport(1400, 900);
  let resolved = 0;
  await using _app = await openApp(`/${ENVIRONMENT_ID}/thread-a`, (router) => {
    startThreadOverlayRetention(router);
    router.subscribe("onResolved", () => (resolved += 1));
  });
  const button = page.getByRole("button", { name: "Connections" }).first();
  await expect.element(button).toBeVisible();
  const before = resolved;
  await userEvent.click(button);
  // The router settles again without leaving the open thread.
  await vi.waitFor(() => expect(resolved).toBeGreaterThan(before));
  await expect.element(page.getByRole("dialog", { name: "Connections" })).toBeVisible();
});
