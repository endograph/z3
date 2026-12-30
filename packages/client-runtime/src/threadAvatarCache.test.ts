import type { AssetCreateUrlResult } from "@t3tools/contracts/assets";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadAvatarAssetId } from "@t3tools/contracts/threadAvatarTag";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import type { PreparedConnection } from "./connection/model.ts";
import { KEPT_IMAGE_MAX_DATA_URL_LENGTH } from "./keptImages.ts";
import { createThreadAvatarImageAtomFamily } from "./state/assets.ts";
import {
  createThreadAvatarCache,
  THREAD_AVATAR_CACHE_MAX_BYTES,
  THREAD_AVATAR_CACHE_MAX_ENTRIES,
  type ThreadAvatarEntry,
  type ThreadAvatarStorage,
} from "./threadAvatarCache.ts";

const remote = EnvironmentId.make("remote");
const other = EnvironmentId.make("other");
const asset = (digit: number) => ThreadAvatarAssetId.make(`${String(digit).repeat(16)}.svg`);
const target = (thread: string, digit = 1, environmentId = remote) => ({
  environmentId,
  threadId: ThreadId.make(thread),
  assetId: asset(digit),
});
const url = (digit: number) => `https://remote.test/api/assets/token/${asset(digit)}`;
const image = (text: string) => `data:image/svg+xml;base64,${text}`;
const signal = () => new AbortController().signal;

/** One device: caches made from it share its storage, as the app does across restarts. */
function device() {
  const records = new Map<string, ThreadAvatarEntry>();
  const storage: ThreadAvatarStorage = {
    list: async () => [...records.values()],
    put: async (key, entry) => {
      records.set(key, entry);
    },
    remove: async (key) => {
      records.delete(key);
    },
  };
  const load = vi.fn(async (from: string): Promise<string | null> =>
    image(from.includes(asset(1)) ? "one" : "two"),
  );
  return { records, load, start: () => createThreadAvatarCache({ storage, load }) };
}

describe("thread avatar cache", () => {
  it("keeps the last known avatar through a restart and a failed download of a new one", async () => {
    const { load, start } = device();
    const first = start();
    await first.resolve(target("a"), url(1), signal());
    await first.flush();

    const restarted = start();
    await restarted.hydrate();
    expect(restarted.peek(target("a"))).toMatchObject({ assetId: asset(1), dataUrl: image("one") });

    load.mockRejectedValueOnce(new Error("offline"));
    expect(await restarted.resolve(target("a", 2), url(2), signal())).toBe(image("one"));
    expect(restarted.peek(target("a"))?.assetId).toBe(asset(1));

    expect(await restarted.resolve(target("a", 2), url(2), signal())).toBe(image("two"));
    expect(restarted.peek(target("a"))).toMatchObject({ assetId: asset(2), dataUrl: image("two") });
  });

  it("evicts the oldest avatars first, also after a restart", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1 });
    try {
      const { load, records, start } = device();
      const first = start();
      // The newest key sorts first, which is the order a database can return the rows in.
      for (let i = 0; i < THREAD_AVATAR_CACHE_MAX_ENTRIES; i++) {
        vi.setSystemTime(i + 1);
        await first.resolve(target(`small-${9999 - i}`), url(1), signal());
      }
      await first.flush();
      const sorted = [...records].toSorted(([left], [right]) => left.localeCompare(right));
      records.clear();
      for (const [key, entry] of sorted) records.set(key, entry);

      const restarted = start();
      await restarted.resolve(target("new"), url(1), signal());
      expect(restarted.peek(target("small-9999"))).toBeNull();
      expect(restarted.peek(target("small-9998"))).not.toBeNull();

      const large = image("a".repeat(KEPT_IMAGE_MAX_DATA_URL_LENGTH - 64));
      load.mockResolvedValue(large);
      for (let i = 0; i < 40; i++) await restarted.resolve(target(`large-${i}`), url(1), signal());
      await restarted.flush();
      expect(restarted.peek(target("large-0"))).toBeNull();
      expect(restarted.peek(target("large-39"))?.dataUrl).toBe(large);
      const total = [...records.values()].reduce((sum, entry) => sum + entry.dataUrl.length, 0);
      expect(total).toBeLessThanOrEqual(THREAD_AVATAR_CACHE_MAX_BYTES);
    } finally {
      vi.useRealTimers();
    }
  });

  it("forgets only a cleared environment, with a download that was under way", async () => {
    const { load, records, start } = device();
    const cache = start();
    await cache.resolve(target("a"), url(1), signal());
    await cache.resolve(target("a", 1, other), url(1), signal());
    const download = Promise.withResolvers<string>();
    const started = Promise.withResolvers<void>();
    load.mockImplementationOnce(() => {
      started.resolve();
      return download.promise;
    });
    const late = cache.resolve(target("b"), url(1), signal());
    await started.promise;
    await cache.clearEnvironment(remote);
    download.resolve(image("late"));
    await late;
    await cache.flush();
    expect([...records.values()].map((entry) => entry.environmentId)).toEqual([other]);
    expect(cache.peek(target("b"))).toBeNull();
  });
});

describe("thread avatar image", () => {
  it("asks for a URL only without a kept copy, and shows the last avatar until the new one loads", async () => {
    const { load, start } = device();
    const cache = start();
    await cache.resolve(target("a"), url(1), signal());
    const minted: string[] = [];
    const connection = Atom.make(
      Option.some({ httpBaseUrl: "https://remote.test" } as PreparedConnection),
    );
    const imageAtom = createThreadAvatarImageAtomFamily({
      createUrl: ({ input }) =>
        Atom.make(() => {
          const { resource } = input;
          if (resource._tag !== "thread-avatar") throw new Error("Unexpected resource.");
          minted.push(resource.assetId);
          return AsyncResult.success<AssetCreateUrlResult>({
            relativeUrl: `/api/assets/token/${resource.assetId}`,
            expiresAt: 4e12,
          });
        }),
      preparedConnectionValueAtom: () => connection,
      cache,
    });
    const registry = AtomRegistry.make();
    const unmount = registry.mount(imageAtom(target("a")));
    expect(registry.get(imageAtom(target("a")))).toBe(image("one"));
    expect(minted).toEqual([]);
    unmount();

    const download = Promise.withResolvers<string>();
    load.mockReturnValueOnce(download.promise);
    const shown = Promise.withResolvers<string | null>();
    const unsubscribe = registry.subscribe(imageAtom(target("a", 2)), shown.resolve);
    expect(registry.get(imageAtom(target("a", 2)))).toBe(image("one"));
    download.resolve(image("two"));
    expect(await shown.promise).toBe(image("two"));
    expect(minted).toEqual([asset(2)]);
    unsubscribe();
    registry.dispose();
  });
});
