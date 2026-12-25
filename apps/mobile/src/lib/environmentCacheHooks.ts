// foxnet: lets caches outside connection/ attach to MobileDatabase without
// connection/ importing them (importing state/threadStatusSummary creates a
// cycle with connection/runtime and leaves the cache store layer undefined).

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as MobileDatabase from "../persistence/mobile-database";

type Database = MobileDatabase.MobileDatabase["Service"];

export interface EnvironmentCacheHooks {
  readonly attach: (database: Database) => void;
  readonly clear: (environmentId: EnvironmentId) => void;
}

const hooks = new Set<EnvironmentCacheHooks>();
let attached: Database | undefined;

/** Registers a cache; it attaches at once if the database is already open. */
export function registerEnvironmentCache(cache: EnvironmentCacheHooks): () => void {
  hooks.add(cache);
  if (attached !== undefined) cache.attach(attached);
  return () => {
    hooks.delete(cache);
  };
}

export function attachEnvironmentCaches(database: Database): void {
  attached = database;
  for (const cache of hooks) cache.attach(database);
}

export function clearEnvironmentCaches(environmentId: EnvironmentId): void {
  for (const cache of hooks) cache.clear(environmentId);
}
