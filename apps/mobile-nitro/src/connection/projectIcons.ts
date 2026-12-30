import {
  createProjectFaviconCache,
  createProjectFaviconImageLoader,
} from "@t3tools/client-runtime/project-favicon-cache";

import { t3Platform } from "../platform/native.ts";
import { createThreadAvatarCache } from "@t3tools/client-runtime/thread-avatar-cache";
import {
  createProjectIconStorage,
  createThreadAvatarStorage,
  type ProjectIconFiles,
} from "./projectIconStorage.ts";

const files: ProjectIconFiles = {
  readFile: (path) => t3Platform().readCacheFile(path),
  writeFile: (path, contents) => t3Platform().writeCacheFile(path, contents),
  removeFiles: (path) => t3Platform().removeCacheFiles(path),
};
// Nitro has no downscaler. Larger bitmaps are displayed online without being saved.
const load = createProjectFaviconImageLoader({});
export const projectIconCache = createProjectFaviconCache({
  storage: createProjectIconStorage(files),
  load,
});
export const threadAvatarCache = createThreadAvatarCache({
  storage: createThreadAvatarStorage(files),
  load,
});
