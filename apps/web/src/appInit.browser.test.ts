import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { startThreadOverlayRetention } from "./appInit";
import type { AppRouter } from "./router";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { connectionsDialog } from "./state/threadFollows";

it("closes a thread's dialog when the page leaves its thread, not when it resolves again", () => {
  let threadId = "open";
  const resolvers: Array<() => void> = [];
  startThreadOverlayRetention({
    state: {
      get matches() {
        return [{ params: { environmentId: "environment", threadId } }];
      },
    },
    subscribe: (_event: string, listener: () => void) => resolvers.push(listener),
  } as unknown as AppRouter);
  const resolve = () => resolvers.forEach((listener) => listener());
  const shown = () => appAtomRegistry.get(connectionsDialog.atom)?.threadRef.threadId;

  // Opened from a thread list, for a thread that is not the one on screen.
  connectionsDialog.open({
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("listed"),
  });
  resolve();
  expect(shown()).toBe("listed");

  threadId = "another";
  resolve();
  expect(shown()).toBeUndefined();
});
