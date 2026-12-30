import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { mediaMimeType } from "@t3tools/shared/mediaPreview";
import {
  getProjectFaviconCacheKey,
  getProjectFaviconResourceKey,
  isProjectFaviconFallbackUrl,
} from "@t3tools/shared/projectFavicon";
import * as Base64 from "effect/encoding/Base64";
import * as Schema from "effect/Schema";

import {
  createKeptImages,
  KEPT_IMAGE_MAX_DATA_URL_LENGTH,
  KeptImageDataUrl,
  type KeptImageStorage,
} from "./keptImages.ts";

export const PROJECT_FAVICON_THUMBNAIL_SIZE = 96;
/** A larger bitmap is scaled down to this. SVGs are kept as they are, up to `keptImages.ts`'s limit. */
export const PROJECT_FAVICON_MAX_DATA_URL_LENGTH = 32 * 1024;
/** The largest bitmap the server stores as a thread avatar. */
const IMAGE_MAX_SOURCE_BYTES = 5 * 1024 * 1024;
export const PROJECT_FAVICON_CACHE_MAX_BYTES = 8 * 1024 * 1024;
export const PROJECT_FAVICON_CACHE_MAX_ENTRIES = 512;

export interface ProjectFaviconTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly faviconPath?: string | null | undefined;
}

const Entry = Schema.Struct({
  environmentId: EnvironmentId,
  cwd: Schema.String,
  faviconPath: Schema.NullOr(Schema.String),
  revision: Schema.String,
  dataUrl: KeptImageDataUrl,
  savedAt: Schema.optionalKey(Schema.Number),
});
export type ProjectFaviconEntry = typeof Entry.Type;
const decodeEntry = Schema.decodeUnknownOption(Entry);
const isImageDataUrl = Schema.is(KeptImageDataUrl);

function keyFor(target: ProjectFaviconTarget) {
  return getProjectFaviconResourceKey(target.environmentId, target.cwd, target.faviconPath);
}

export type ProjectFaviconStorage = KeptImageStorage<ProjectFaviconEntry>;

async function readBounded(response: Response, maxBytes: number) {
  const declared = Number(response.headers.get("content-length"));
  if (declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.body) {
    const bytes = new Uint8Array<ArrayBuffer>(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) return null;
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) return null;
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array<ArrayBuffer>(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Reads an image into a data URL. SVGs stay as they are, because rasterizing them without intrinsic
 * dimensions is unreliable; larger bitmaps go through the platform downscaler. Null when the image
 * is too large to keep.
 */
export function createProjectFaviconImageLoader(input: {
  readonly fetch?: typeof fetch;
  readonly maxBitmapDataUrlLength?: number;
  /** Without one, bitmaps are kept as they are up to the limit of an SVG. */
  readonly downscale?: (
    image: {
      readonly url: string;
      readonly mimeType: string;
      readonly bytes: Uint8Array<ArrayBuffer>;
    },
    signal: AbortSignal,
  ) => Promise<string>;
}) {
  const maxBitmapLength = input.downscale
    ? (input.maxBitmapDataUrlLength ?? PROJECT_FAVICON_MAX_DATA_URL_LENGTH)
    : KEPT_IMAGE_MAX_DATA_URL_LENGTH;
  return async (url: string, signal: AbortSignal): Promise<string | null> => {
    const response = await (input.fetch ?? globalThis.fetch)(url, { signal });
    if (!response.ok) throw new Error(`Project icon request failed with ${response.status}.`);
    const contentType = response.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    const mimeType = contentType?.startsWith("image/") ? contentType : mediaMimeType(url);
    if (!mimeType) throw new Error("Project icon has no image type.");
    const bytes = await readBounded(response, IMAGE_MAX_SOURCE_BYTES);
    signal.throwIfAborted();
    if (!bytes) return null;
    if (bytes.byteLength === 0) throw new Error("Project icon is empty.");
    const prefix = `data:${mimeType};base64,`;
    const isSvg = mimeType === "image/svg+xml";
    const length = prefix.length + Math.ceil(bytes.byteLength / 3) * 4;
    if (length <= (isSvg ? KEPT_IMAGE_MAX_DATA_URL_LENGTH : maxBitmapLength)) {
      return prefix + Base64.encode(bytes);
    }
    if (isSvg || !input.downscale) return null;
    return input.downscale({ url, mimeType, bytes }, signal);
  };
}

export function createProjectFaviconCache(input: {
  readonly storage: ProjectFaviconStorage;
  readonly load: (url: string, signal: AbortSignal) => Promise<string | null>;
}) {
  const images = createKeptImages({
    storage: input.storage,
    decode: decodeEntry,
    keyOf: keyFor,
    maxEntries: PROJECT_FAVICON_CACHE_MAX_ENTRIES,
    maxBytes: PROJECT_FAVICON_CACHE_MAX_BYTES,
  });

  const peek = (target: ProjectFaviconTarget) => images.get(keyFor(target))?.dataUrl ?? null;

  const resolve = async (
    target: ProjectFaviconTarget,
    url: string | null,
    signal: AbortSignal,
  ): Promise<string | null> => {
    const mayKeep = await images.begin(target.environmentId);
    if (!mayKeep() || signal.aborted || url === null) return peek(target);
    const key = keyFor(target);
    if (isProjectFaviconFallbackUrl(url)) {
      images.remove(key);
      return null;
    }
    const revision = getProjectFaviconCacheKey(target.environmentId, target.cwd, url);
    const cached = images.get(key);
    images.touch(key);
    if (cached?.revision === revision) return cached.dataUrl;
    try {
      const dataUrl = await input.load(url, signal);
      if (signal.aborted || !mayKeep()) return peek(target);
      if (isImageDataUrl(dataUrl)) {
        images.keep({
          environmentId: target.environmentId,
          cwd: target.cwd,
          faviconPath: target.faviconPath || null,
          revision,
          dataUrl,
        });
        return dataUrl;
      }
      if (cached && images.get(key) === cached) images.remove(key);
      return url;
    } catch {}
    return peek(target) ?? url;
  };

  return {
    hydrate: images.hydrate,
    peek,
    resolve,
    makeRoom: (environmentId: EnvironmentId, wanted: ReadonlyArray<ProjectFaviconTarget>) =>
      images.makeRoom(environmentId, new Set(wanted.map(keyFor))),
    clearEnvironment: images.clearEnvironment,
    clearAll: images.clearAll,
    flush: images.flush,
  };
}

export type ProjectFaviconCache = ReturnType<typeof createProjectFaviconCache>;
