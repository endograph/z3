import type { ProjectFaviconStorage } from "@t3tools/client-runtime/project-favicon-cache";
import * as Schema from "effect/Schema";

import { hashQueryKey } from "./queryCache.ts";

/** Lists the icon files, because the platform cannot list a folder. */
const INDEX_PATH = "project-icons.json";
const decodeIndex = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeIcon = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

export interface ProjectIconFiles {
  readonly readFile: (path: string) => Promise<string | undefined>;
  readonly writeFile: (path: string, contents: string) => Promise<void>;
  readonly removeFiles: (path: string) => Promise<void>;
}

/**
 * Project icons, each a file in its environment's cache folder, so that whatever clears that
 * folder deletes them too.
 */
export function createProjectIconStorage(files: ProjectIconFiles): ProjectFaviconStorage {
  let index: Promise<Set<string>> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const readIndex = () =>
    (index ??= files
      .readFile(INDEX_PATH)
      .then((contents) => new Set(contents === undefined ? [] : decodeIndex(contents)))
      .catch(() => new Set<string>()));
  // One write at a time, so an older index never replaces a newer one.
  const enqueue = (write: () => Promise<void>) => {
    const written = queue.then(write);
    queue = written.catch(() => {});
    return written;
  };
  const writeIndex = (paths: ReadonlySet<string>) =>
    files.writeFile(INDEX_PATH, JSON.stringify([...paths]));
  const pathFor = (environmentId: string, key: string) =>
    `${encodeURIComponent(environmentId)}/project-icons/${hashQueryKey(key)}.json`;

  return {
    list: async () => {
      const icons = await Promise.all(
        Array.from(await readIndex(), async (path) => {
          try {
            const contents = await files.readFile(path);
            return contents === undefined ? [] : [decodeIcon(contents)];
          } catch {
            return [];
          }
        }),
      );
      return icons.flat();
    },
    put: (key, entry) =>
      enqueue(async () => {
        const path = pathFor(entry.environmentId, key);
        await files.writeFile(path, JSON.stringify(entry));
        const paths = await readIndex();
        if (paths.has(path)) return;
        paths.add(path);
        await writeIndex(paths);
      }),
    remove: (key, entry) =>
      enqueue(async () => {
        const path = pathFor(entry.environmentId, key);
        const paths = await readIndex();
        if (paths.delete(path)) await writeIndex(paths);
        await files.removeFiles(path);
      }),
  };
}
