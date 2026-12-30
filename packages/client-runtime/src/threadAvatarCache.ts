import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadAvatarAssetId } from "@t3tools/contracts/threadAvatarTag";
import * as Schema from "effect/Schema";

import { createKeptImages, KeptImageDataUrl, type KeptImageStorage } from "./keptImages.ts";

/** Sharp in the largest place an avatar shows, on a 3x screen too. */
export const THREAD_AVATAR_THUMBNAIL_SIZE = 192;
/** A larger bitmap is scaled down to this. */
export const THREAD_AVATAR_MAX_BITMAP_DATA_URL_LENGTH = 128 * 1024;
export const THREAD_AVATAR_CACHE_MAX_BYTES = 16 * 1024 * 1024;
export const THREAD_AVATAR_CACHE_MAX_ENTRIES = 1024;

export interface ThreadAvatarRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface ThreadAvatarTarget extends ThreadAvatarRef {
  readonly assetId: ThreadAvatarAssetId;
}

const Entry = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  assetId: ThreadAvatarAssetId,
  dataUrl: KeptImageDataUrl,
  savedAt: Schema.optionalKey(Schema.Number),
});
export type ThreadAvatarEntry = typeof Entry.Type;
export type ThreadAvatarStorage = KeptImageStorage<ThreadAvatarEntry>;
const decodeEntry = Schema.decodeUnknownOption(Entry);
const isImageDataUrl = Schema.is(KeptImageDataUrl);

const keyFor = (ref: ThreadAvatarRef) => JSON.stringify([ref.environmentId, ref.threadId]);

/**
 * The last uploaded avatar of each thread. Asset ids are content hashes, so a kept copy of the
 * asset a thread names is that asset, and any other copy is the avatar the thread had before.
 */
export function createThreadAvatarCache(input: {
  readonly storage: ThreadAvatarStorage;
  readonly load: (url: string, signal: AbortSignal) => Promise<string | null>;
}) {
  const images = createKeptImages({
    storage: input.storage,
    decode: decodeEntry,
    keyOf: keyFor,
    maxEntries: THREAD_AVATAR_CACHE_MAX_ENTRIES,
    maxBytes: THREAD_AVATAR_CACHE_MAX_BYTES,
  });

  const peek = (ref: ThreadAvatarRef) => images.get(keyFor(ref)) ?? null;

  /**
   * Loads the avatar and keeps it. Returns the image to show: `url` itself when it cannot be kept,
   * or the thread's last known avatar when the download failed.
   */
  const resolve = async (
    target: ThreadAvatarTarget,
    url: string,
    signal: AbortSignal,
  ): Promise<string> => {
    const { environmentId, threadId, assetId } = target;
    const mayKeep = await images.begin(environmentId);
    const last = () => peek(target)?.dataUrl ?? url;
    if (signal.aborted || !mayKeep()) return last();
    const cached = peek(target);
    if (cached?.assetId === assetId) return cached.dataUrl;
    try {
      const dataUrl = await input.load(url, signal);
      if (signal.aborted || !mayKeep()) return last();
      if (!isImageDataUrl(dataUrl)) {
        if (cached && peek(target) === cached) images.remove(keyFor(target));
        return url;
      }
      if (peek(target)?.assetId !== assetId) {
        images.keep({ environmentId, threadId, assetId, dataUrl });
      }
      return dataUrl;
    } catch {}
    return last();
  };

  return {
    hydrate: images.hydrate,
    peek,
    subscribe: (ref: ThreadAvatarRef, listener: () => void) =>
      images.subscribe(keyFor(ref), listener),
    resolve,
    makeRoom: (environmentId: EnvironmentId, wanted: ReadonlyArray<ThreadAvatarRef>) =>
      images.makeRoom(environmentId, new Set(wanted.map(keyFor))),
    clearEnvironment: images.clearEnvironment,
    clearAll: images.clearAll,
    flush: images.flush,
  };
}

export type ThreadAvatarCache = ReturnType<typeof createThreadAvatarCache>;
