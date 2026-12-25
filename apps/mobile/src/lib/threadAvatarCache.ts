/**
 * Local cache of uploaded thread avatars (`thread-avatar` kind in mobile-database), keyed by
 * thread and content-hash `assetId` so avatars remain visible while an environment is offline.
 */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadAvatarAssetId } from "@t3tools/contracts/threadAvatarTag";
import { createProjectFaviconImageLoader } from "@t3tools/client-runtime/project-favicon-cache";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

import * as MobileDatabase from "../persistence/mobile-database";
import { downscaleProjectFavicon } from "./projectFaviconDatabaseCache";

/** Bitmaps: small ones as they are, bigger ones downscaled to a 96 px PNG or JPEG. */
const loadBitmap = createProjectFaviconImageLoader({ downscale: downscaleProjectFavicon });

async function loadAvatar(assetId: ThreadAvatarAssetId, url: string, signal: AbortSignal) {
  if (!assetId.endsWith(".svg")) return loadBitmap(url, signal);
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Thread avatar request failed with ${response.status}.`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const dataUrl = `data:image/svg+xml;base64,${Base64.encode(bytes)}`;
  if (dataUrl.length > MAX_SVG_DATA_URL_LENGTH) throw new Error("Thread avatar SVG is too big.");
  return dataUrl;
}

const CACHE_KIND = "thread-avatar";
const CACHE_SCHEMA_VERSION = 1;
const MAX_ENTRIES = 256;
const MAX_BYTES = 4 * 1024 * 1024;
/**
 * SVGs are kept as they are, up to this size (agent-drawn ones run 1–60 KB). The project-icon
 * cache leaves SVGs over 32 KB remote, which would miss most bot avatars.
 */
const MAX_SVG_DATA_URL_LENGTH = 128 * 1024;

const Entry = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  assetId: ThreadAvatarAssetId,
  dataUrl: Schema.String.check(
    Schema.isMaxLength(MAX_SVG_DATA_URL_LENGTH),
    Schema.isPattern(/^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]+={0,2}$/),
  ),
});
export type CachedThreadAvatar = typeof Entry.Type;
const decodeEntry = Schema.decodeUnknownOption(Entry);

type Database = MobileDatabase.MobileDatabase["Service"];

let database: Database | undefined;
let hydration: Promise<void> | undefined;
/** Bumped by a clear, so loads and thumbnails started before it are dropped. */
let generation = 0;
const entries = new Map<string, CachedThreadAvatar>();
const inFlight = new Set<string>();
const listeners = new Set<() => void>();

const keyFor = (environmentId: EnvironmentId, threadId: ThreadId) =>
  `${environmentId}\u0000${threadId}`;
const notify = () => {
  for (const listener of listeners) listener();
};
const persist = <E>(use: (database: Database) => Effect.Effect<void, E>) => {
  if (database) Effect.runPromise(use(database)).catch(() => {});
};

function remove(key: string) {
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  persist((db) => db.removeCache(entry.environmentId, CACHE_KIND, entry.threadId));
}

/** Oldest first: the map keeps insertion order, and a refreshed entry is re-inserted. */
function trim() {
  let bytes = 0;
  for (const entry of entries.values()) bytes += entry.dataUrl.length;
  while (entries.size > MAX_ENTRIES || bytes > MAX_BYTES) {
    const oldest = entries.entries().next().value;
    if (!oldest) break;
    bytes -= oldest[1].dataUrl.length;
    remove(oldest[0]);
  }
}

function hydrate() {
  const db = database;
  if (!db || hydration) return;
  const start = generation;
  hydration = Effect.runPromise(db.listCache(CACHE_KIND)).then(
    (payloads) => {
      if (start !== generation) return;
      for (const payload of payloads) {
        try {
          const entry = decodeEntry(JSON.parse(payload));
          if (Option.isNone(entry)) continue;
          const key = keyFor(entry.value.environmentId, entry.value.threadId);
          // An entry saved since launch is newer than the stored one.
          if (!entries.has(key)) entries.set(key, entry.value);
        } catch {}
      }
      trim();
      notify();
    },
    () => {},
  );
}

/** Called once the mobile database is open (`environment-cache-store.ts`); loads the entries. */
export function attachThreadAvatarDatabase(service: Database) {
  database = service;
  hydrate();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The thread's last known uploaded avatar, or null. */
export function useCachedThreadAvatar(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): CachedThreadAvatar | null {
  const key = keyFor(environmentId, threadId);
  return useSyncExternalStore(subscribe, () => entries.get(key) ?? null);
}

/** Thumbnails the avatar the thread now shows from `url`, unless that asset is already kept. */
export function rememberThreadAvatar(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  assetId: ThreadAvatarAssetId,
  url: string,
) {
  const key = keyFor(environmentId, threadId);
  if (!database || entries.get(key)?.assetId === assetId || inFlight.has(key)) return;
  inFlight.add(key);
  const start = generation;
  loadAvatar(assetId, url, new AbortController().signal)
    .then((dataUrl) => {
      const entry = decodeEntry({ environmentId, threadId, assetId, dataUrl });
      if (start !== generation || Option.isNone(entry)) return;
      entries.delete(key);
      entries.set(key, entry.value);
      persist((db) =>
        db.saveCache(
          environmentId,
          CACHE_KIND,
          threadId,
          CACHE_SCHEMA_VERSION,
          JSON.stringify(entry.value),
        ),
      );
      trim();
      notify();
    })
    // An image too big to keep (even downscaled) isn't kept.
    .catch(() => {})
    .finally(() => inFlight.delete(key));
}

/** The thread no longer has an uploaded avatar (its tags say so). */
export function forgetThreadAvatar(environmentId: EnvironmentId, threadId: ThreadId) {
  const key = keyFor(environmentId, threadId);
  if (!entries.has(key)) return;
  remove(key);
  notify();
}

/**
 * Drops entries from memory after the caller cleared the rows (`clearEnvironmentCache` or
 * `clearAllCaches`), for one environment or all.
 */
export function clearThreadAvatarCache(environmentId?: EnvironmentId) {
  generation += 1;
  for (const [key, entry] of entries) {
    if (environmentId === undefined || entry.environmentId === environmentId) entries.delete(key);
  }
  notify();
}
