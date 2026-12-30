import type { KeptImage, KeptImageStorage } from "@t3tools/client-runtime/kept-images";
import * as Effect from "effect/Effect";

import type * as MobileDatabase from "../persistence/mobile-database";

const CACHE_SCHEMA_VERSION = 1;

type Database = MobileDatabase.MobileDatabase["Service"];

let database: Database | undefined;
let whenLaunchFresh = () => Promise.resolve();
const readAsked = Promise.withResolvers<void>();

/** Called once the mobile database is open (`environment-cache-store.ts`). */
export function attachImageDatabase(service: Database, launchFresh: () => Promise<void>) {
  whenLaunchFresh = launchFresh;
  database = service;
}

const runDatabase = <A, E>(use: (database: Database) => Effect.Effect<A, E>) =>
  database
    ? Effect.runPromise(use(database))
    : Promise.reject(new Error("Image storage is not attached."));

/** Images saved as rows of `kind`, so whatever clears an environment's rows clears them too. */
export function createImageStorage<Entry extends KeptImage>(
  kind: MobileDatabase.ClientCacheKind,
  rowKey: (key: string, entry: Entry) => string,
): KeptImageStorage<Entry> {
  return {
    // A clear needs saved rows even if the app is hidden and launch never finishes.
    beforeClear: () => readAsked.resolve(),
    list: async () => {
      await Promise.race([whenLaunchFresh(), readAsked.promise]);
      return runDatabase((database) =>
        database.listCache(kind).pipe(
          Effect.map((payloads) =>
            payloads.flatMap((payload): Array<unknown> => {
              try {
                return [JSON.parse(payload)];
              } catch {
                return [];
              }
            }),
          ),
        ),
      );
    },
    put: (key, entry) =>
      runDatabase((database) =>
        database.saveCache(
          entry.environmentId,
          kind,
          rowKey(key, entry),
          CACHE_SCHEMA_VERSION,
          JSON.stringify(entry),
        ),
      ),
    remove: (key, entry) =>
      runDatabase((database) =>
        database.removeCache(entry.environmentId, kind, rowKey(key, entry)),
      ),
  };
}
