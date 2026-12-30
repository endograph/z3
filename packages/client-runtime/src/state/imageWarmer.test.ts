import type { AssetResource } from "@t3tools/contracts/assets";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createProjectFaviconCache } from "../projectFaviconCache.ts";
import { createThreadAvatarCache, THREAD_AVATAR_CACHE_MAX_ENTRIES } from "../threadAvatarCache.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import type { EnvironmentShellStatus } from "./environmentShells.ts";
import { startImageWarmer } from "./imageWarmer.ts";

const environmentId = EnvironmentId.make("remote");
const offlineId = EnvironmentId.make("offline");
const assetId = (index: number) => `${index.toString(16).padStart(16, "0")}.svg`;

const snapshotOf = (input: {
  readonly avatars: ReadonlyArray<string>;
  readonly projects?: ReadonlyArray<{ workspaceRoot: string; projectIcon?: unknown }>;
}) =>
  ({
    threads: input.avatars.map((asset, index) => ({
      id: `thread-${index}`,
      tags: [`avatar:asset:${asset}`],
      updatedAt: DateTime.makeUnsafe(input.avatars.length - index),
    })),
    projects: input.projects ?? [],
  }) as unknown as OrchestrationV2ShellSnapshot;

const loadIcon = async () => "data:image/svg+xml;base64,aWNvbg==";

function setup(snapshot: OrchestrationV2ShellSnapshot, load: () => Promise<string> = loadIcon) {
  const storage = { list: async () => [], put: async () => {}, remove: async () => {} };
  const threadAvatars = createThreadAvatarCache({ storage, load });
  const projectIcons = createProjectFaviconCache({ storage, load });
  const registry = AtomRegistry.make();
  const status = Atom.make<EnvironmentShellStatus>("live");
  const snapshotAtom = Atom.make(snapshot);
  const requests: AssetResource[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const start = () =>
    startImageWarmer({
      registry,
      catalogValueAtom: Atom.make({
        isReady: true,
        entries: new Map([[environmentId, { enabled: true }]]),
      } as unknown as EnvironmentCatalogState),
      shellStatusAtom: () => status,
      snapshotAtom: () => snapshotAtom,
      mintUrl: {
        label: "mint",
        run: (_registry, { input }) =>
          Effect.promise(async () => {
            requests.push(input);
            maxInFlight = Math.max(maxInFlight, ++inFlight);
            await Promise.resolve();
            inFlight -= 1;
            const name =
              input._tag === "project-favicon" && input.cwd === "/no-icon"
                ? "project-favicon-missing"
                : "v1-icon.svg";
            return `https://remote.test/api/assets/token/${name}`;
          }),
      },
      projectIcons,
      threadAvatars,
      whenIdle: async () => {},
    });
  return {
    threadAvatars,
    projectIcons,
    registry,
    status,
    snapshotAtom,
    requests,
    maxInFlight: () => maxInFlight,
    start,
  };
}

const avatarOf = (thread: string, environment = environmentId) =>
  ({ environmentId: environment, threadId: thread }) as Parameters<
    ReturnType<typeof setup>["threadAvatars"]["peek"]
  >[0];

describe("startImageWarmer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves images nobody looked at, one at a time, and asks for each only once", async () => {
    const test = setup(
      snapshotOf({
        avatars: [assetId(1), assetId(2)],
        projects: [
          { workspaceRoot: "/icon" },
          { workspaceRoot: "/no-icon" },
          { workspaceRoot: "/emoji", projectIcon: { kind: "emoji", emoji: "x" } },
        ],
      }),
    );
    const stop = test.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(test.threadAvatars.peek(avatarOf("thread-0"))?.assetId).toBe(assetId(1));
    expect(test.threadAvatars.peek(avatarOf("thread-1"))?.assetId).toBe(assetId(2));
    expect(test.projectIcons.peek({ environmentId, cwd: "/icon" })).not.toBeNull();
    expect(test.requests).toHaveLength(4);
    expect(test.maxInFlight()).toBe(1);

    // A new avatar is the only thing left to load, after a reconnect too.
    test.registry.set(test.status, "synchronizing");
    test.registry.set(
      test.snapshotAtom,
      snapshotOf({
        avatars: [assetId(1), assetId(3)],
        projects: [{ workspaceRoot: "/icon" }, { workspaceRoot: "/no-icon" }],
      }),
    );
    expect(test.threadAvatars.peek(avatarOf("thread-0"))).not.toBeNull();
    test.registry.set(test.status, "live");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(test.requests.slice(4)).toEqual([{ _tag: "thread-avatar", assetId: assetId(3) }]);
    stop();
    test.registry.dispose();
  });

  it("tries a failed download again on later connections, but not without end", async () => {
    let failures = 1;
    const test = setup(snapshotOf({ avatars: [assetId(1)] }), async () => {
      if (failures-- > 0) throw new Error("Dropped.");
      return loadIcon();
    });
    const reconnect = async () => {
      test.registry.set(test.status, "synchronizing");
      test.registry.set(test.status, "live");
      await vi.advanceTimersByTimeAsync(5_000);
    };
    const stop = test.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(test.threadAvatars.peek(avatarOf("thread-0"))).toBeNull();
    await reconnect();
    expect(test.threadAvatars.peek(avatarOf("thread-0"))?.assetId).toBe(assetId(1));
    expect(test.requests).toHaveLength(2);

    failures = Number.POSITIVE_INFINITY;
    test.registry.set(test.snapshotAtom, snapshotOf({ avatars: [assetId(2)] }));
    for (let connection = 0; connection < 5; connection += 1) await reconnect();
    expect(test.requests).toHaveLength(5);
    stop();
    test.registry.dispose();
  });

  it("stops when the cache is full instead of evicting another environment's avatars", async () => {
    const test = setup(
      snapshotOf({
        avatars: Array.from({ length: THREAD_AVATAR_CACHE_MAX_ENTRIES }, (_, index) =>
          assetId(index + 1),
        ),
      }),
    );
    const offline = {
      ...avatarOf("away", offlineId),
      assetId: assetId(1),
    } as Parameters<typeof test.threadAvatars.resolve>[0];
    await test.threadAvatars.resolve(
      offline,
      "https://x.test/icon.svg",
      new AbortController().signal,
    );
    const stop = test.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(test.requests).toHaveLength(THREAD_AVATAR_CACHE_MAX_ENTRIES - 1);
    expect(test.threadAvatars.peek(offline)).not.toBeNull();
    // The threads used last come first.
    expect(test.threadAvatars.peek(avatarOf("thread-0"))).not.toBeNull();
    stop();
    test.registry.dispose();
  });
});
