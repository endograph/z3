import type { ProjectFaviconStorage } from "@t3tools/client-runtime/project-favicon-cache";
import type { ThreadAvatarStorage } from "@t3tools/client-runtime/thread-avatar-cache";
import * as Schema from "effect/Schema";

import { hashQueryKey } from "./queryCache.ts";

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
export const createProjectIconStorage = (files: ProjectIconFiles): ProjectFaviconStorage =>
  createStorage(files, "project-icons");
export const createThreadAvatarStorage = (files: ProjectIconFiles): ThreadAvatarStorage =>
  createStorage(files, "thread-avatars");

function createStorage(files: ProjectIconFiles, folder: "project-icons" | "thread-avatars") {
  // The platform cannot list folders. Each image cache maintains its own index.
  const indexPath = `${folder}.json`;
  let index: Promise<Set<string>> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const readIndex = () =>
    (index ??= files
      .readFile(indexPath)
      .then((contents) => new Set(contents === undefined ? [] : decodeIndex(contents)))
      .catch(() => new Set<string>()));
  // One write at a time, so an older index never replaces a newer one.
  const enqueue = (write: () => Promise<void>) => {
    const written = queue.then(write);
    queue = written.catch(() => {});
    return written;
  };
  const writeIndex = (paths: ReadonlySet<string>) =>
    files.writeFile(indexPath, JSON.stringify([...paths]));
  const pathFor = (environmentId: string, key: string) =>
    `${encodeURIComponent(environmentId)}/${folder}/${hashQueryKey(key)}.json`;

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
    put: (key: string, entry: { readonly environmentId: string }) =>
      enqueue(async () => {
        const path = pathFor(entry.environmentId, key);
        await files.writeFile(path, JSON.stringify(entry));
        const paths = await readIndex();
        if (paths.has(path)) return;
        paths.add(path);
        await writeIndex(paths);
      }),
    remove: (key: string, entry: { readonly environmentId: string }) =>
      enqueue(async () => {
        const path = pathFor(entry.environmentId, key);
        const paths = await readIndex();
        if (paths.delete(path)) await writeIndex(paths);
        await files.removeFiles(path);
      }),
  };
}
