import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The server stores thread avatars as SVG up to this size (`ThreadAvatarStore.ts`). */
const SVG_MAX_BYTES = 512 * 1024;
export const KEPT_IMAGE_MAX_DATA_URL_LENGTH =
  "data:image/svg+xml;base64,".length + Math.ceil(SVG_MAX_BYTES / 3) * 4;

/** Reads only the start: the rest comes from our own encoder and can be half a megabyte. */
export const KeptImageDataUrl = Schema.String.check(
  Schema.isMaxLength(KEPT_IMAGE_MAX_DATA_URL_LENGTH),
  Schema.isPattern(/^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]/),
);

export interface KeptImage {
  readonly environmentId: EnvironmentId;
  readonly dataUrl: string;
  /** When it was saved, so eviction stays oldest first after a restart. */
  readonly savedAt?: number;
}

export interface KeptImageStorage<Entry> {
  readonly beforeClear?: () => void;
  readonly list: () => Promise<ReadonlyArray<unknown>>;
  readonly put: (key: string, entry: Entry) => Promise<void>;
  readonly remove: (key: string, entry: Entry) => Promise<void>;
}

/**
 * Images kept on this device so they still show while their environment is offline, also after a
 * restart. All of them are in memory once hydrated, so a view reads them while it renders.
 */
export function createKeptImages<Entry extends KeptImage>(input: {
  readonly storage: KeptImageStorage<Entry>;
  readonly decode: (record: unknown) => Option.Option<Entry>;
  readonly keyOf: (entry: Entry) => string;
  readonly maxEntries: number;
  readonly maxBytes: number;
}) {
  // Oldest first: a map keeps insertion order, and a used or refreshed entry is inserted again.
  const entries = new Map<string, Entry>();
  let bytes = 0;
  const listeners = new Map<string, Set<() => void>>();
  const environmentRevisions = new Map<EnvironmentId, number>();
  let generation = 0;
  let hydration: Promise<void> | undefined;
  let clearing: Promise<void> | undefined;
  const pending = new Set<Promise<void>>();

  const notify = (key: string) => {
    for (const listener of listeners.get(key) ?? []) listener();
  };

  const persist = (operation: () => Promise<void>) => {
    const task: Promise<void> = operation()
      .catch(() => {})
      .finally(() => pending.delete(task));
    pending.add(task);
  };

  const set = (key: string, entry: Entry) => {
    bytes += entry.dataUrl.length - (entries.get(key)?.dataUrl.length ?? 0);
    entries.delete(key);
    entries.set(key, entry);
  };

  const remove = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    bytes -= entry.dataUrl.length;
    persist(() => input.storage.remove(key, entry));
    notify(key);
  };

  const trim = () => {
    while (entries.size > input.maxEntries || bytes > input.maxBytes) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      remove(oldest.value);
    }
  };

  const hydrate = () =>
    (hydration ??= (async () => {
      const records = await input.storage.list();
      const newer = [...entries];
      const saved = records
        .flatMap((record) => Option.toArray(input.decode(record)))
        .sort((left, right) => (left.savedAt ?? 0) - (right.savedAt ?? 0));
      for (const entry of saved) set(input.keyOf(entry), entry);
      // Images loaded while storage was failing are newer than their saved copies.
      for (const [key, entry] of newer) set(key, entry);
      trim();
      for (const key of entries.keys()) notify(key);
    })().catch(() => (hydration = undefined)));

  const flush = async () => {
    await Promise.all(pending);
  };

  // A download that started before the clear sees the revision change and is discarded;
  // one that starts during the clear waits for it, so it cannot repopulate storage.
  const clear = async (environmentId?: EnvironmentId) => {
    if (environmentId === undefined) generation += 1;
    else
      environmentRevisions.set(environmentId, (environmentRevisions.get(environmentId) ?? 0) + 1);
    input.storage.beforeClear?.();
    const previous = clearing;
    const task = (async () => {
      await previous;
      await hydrate();
      for (const [key, entry] of entries) {
        if (environmentId === undefined || entry.environmentId === environmentId) remove(key);
      }
      await flush();
    })().finally(() => {
      if (clearing === task) clearing = undefined;
    });
    clearing = task;
    await task;
  };

  return {
    hydrate,
    get: (key: string): Entry | undefined => entries.get(key),
    subscribe: (key: string, listener: () => void) => {
      const current = listeners.get(key) ?? new Set();
      listeners.set(key, current.add(listener));
      return () => {
        current.delete(listener);
        if (current.size === 0 && listeners.get(key) === current) listeners.delete(key);
      };
    },
    /**
     * Waits until the saved images are read. The result says whether an image that starts to load
     * now may still be kept, which a clear in the meantime rules out.
     */
    begin: async (environmentId: EnvironmentId): Promise<() => boolean> => {
      const startGeneration = generation;
      const startRevision = environmentRevisions.get(environmentId) ?? 0;
      const mayKeep = () =>
        startGeneration === generation &&
        startRevision === (environmentRevisions.get(environmentId) ?? 0);
      while (clearing) await clearing;
      await hydrate();
      // A clear during hydration removes the records just read before a caller may see them.
      if (!mayKeep()) while (clearing) await clearing;
      return mayKeep;
    },
    keep: (entry: Entry) => {
      const key = input.keyOf(entry);
      // oxlint-disable-next-line effecttsgo/global-date -- Image loads run outside an Effect runtime.
      const saved = { ...entry, savedAt: Date.now() };
      set(key, saved);
      persist(() => input.storage.put(key, saved));
      trim();
      notify(key);
    },
    /** Marks the image as used, so older ones are evicted before it. */
    touch: (key: string) => {
      const entry = entries.get(key);
      if (entry) set(key, entry);
    },
    remove,
    /**
     * Makes room for one more image of any size, for an image nobody asked to see yet. It costs
     * only images of the same environment that are not in `wanted`; false when that is not enough.
     */
    makeRoom: (environmentId: EnvironmentId, wanted: ReadonlySet<string>): boolean => {
      const isFull = () =>
        entries.size >= input.maxEntries || bytes + KEPT_IMAGE_MAX_DATA_URL_LENGTH > input.maxBytes;
      if (!isFull()) return true;
      for (const [key, entry] of entries) {
        if (entry.environmentId !== environmentId || wanted.has(key)) continue;
        remove(key);
        if (!isFull()) return true;
      }
      return false;
    },
    clearEnvironment: (environmentId: EnvironmentId) => clear(environmentId),
    clearAll: () => clear(),
    flush,
  };
}
