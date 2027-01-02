import type { KeptImageStorage } from "@t3tools/client-runtime/kept-images";

const STORE_NAME = "images";

function completed(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("abort", () => reject(transaction.error));
    transaction.addEventListener("error", () => reject(transaction.error));
  });
}

/** Images saved in an IndexedDB database of their own. */
export function createImageDatabase<Entry>(name: string, version: number): KeptImageStorage<Entry> {
  let database: Promise<IDBDatabase> | undefined;
  let connection: IDBDatabase | undefined;

  function forget(db: IDBDatabase) {
    if (connection !== db) return;
    connection = undefined;
    database = undefined;
  }

  function openDatabase() {
    return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, version);
      request.addEventListener("upgradeneeded", () => {
        for (const store of request.result.objectStoreNames) {
          if (store !== STORE_NAME) request.result.deleteObjectStore(store);
        }
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME);
        }
      });
      request.addEventListener("success", () => {
        const db = request.result;
        db.addEventListener("close", () => forget(db));
        // Another tab upgrading or deleting the cache waits on this connection.
        db.addEventListener("versionchange", () => {
          forget(db);
          db.close();
        });
        connection = db;
        database = Promise.resolve(db);
        resolve(db);
      });
      request.addEventListener("error", () => {
        database = undefined;
        reject(request.error);
      });
      // A blocked open stays pending until other tabs close their connections, and a new open
      // would queue behind it. Fail fast meanwhile; its eventual success replaces the rejection.
      request.addEventListener("blocked", () => reject(new Error("Image cache is blocked.")));
    }));
  }

  async function withStore<A>(
    mode: IDBTransactionMode,
    use: (store: IDBObjectStore) => IDBRequest<A> | void,
    retry = true,
  ): Promise<A | undefined> {
    const db = await openDatabase();
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(STORE_NAME, mode);
    } catch (error) {
      // Browsers can close a connection without a close event.
      if (error instanceof DOMException && error.name === "InvalidStateError") {
        forget(db);
        if (retry) return withStore(mode, use, false);
      }
      throw error;
    }
    const request = use(transaction.objectStore(STORE_NAME));
    await completed(transaction);
    return request?.result;
  }

  return {
    list: async () => (await withStore("readonly", (store) => store.getAll())) ?? [],
    put: async (key, entry) => {
      await withStore("readwrite", (store) => store.put(entry, key));
    },
    remove: async (key) => {
      await withStore("readwrite", (store) => store.delete(key));
    },
  };
}
