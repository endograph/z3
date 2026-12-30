import {
  createProjectFaviconCache,
  createProjectFaviconImageLoader,
} from "@t3tools/client-runtime/project-favicon-cache";

import { t3Platform } from "../platform/native.ts";
import { createProjectIconStorage } from "./projectIconStorage.ts";

/** Project icons kept on the phone. The app has no downscaler, so a bitmap over 512 KB is not. */
export const projectIconCache = createProjectFaviconCache({
  storage: createProjectIconStorage({
    readFile: (path) => t3Platform().readCacheFile(path),
    writeFile: (path, contents) => t3Platform().writeCacheFile(path, contents),
    removeFiles: (path) => t3Platform().removeCacheFiles(path),
  }),
  load: createProjectFaviconImageLoader({}),
});
