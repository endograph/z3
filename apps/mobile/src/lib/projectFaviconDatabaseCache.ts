import {
  createProjectFaviconCache as createSharedProjectFaviconCache,
  createProjectFaviconImageLoader,
  PROJECT_FAVICON_MAX_DATA_URL_LENGTH,
  PROJECT_FAVICON_THUMBNAIL_SIZE,
} from "@t3tools/client-runtime/project-favicon-cache";

import { createImageStorage } from "./imageDatabase";
import { createImageDownscaler } from "./imageDownscaler";

export const downscaleProjectFavicon = createImageDownscaler(
  [PROJECT_FAVICON_THUMBNAIL_SIZE, PROJECT_FAVICON_THUMBNAIL_SIZE / 2],
  PROJECT_FAVICON_MAX_DATA_URL_LENGTH,
);

export const projectFaviconDatabaseCache = createSharedProjectFaviconCache({
  storage: createImageStorage("project-favicon", (key) => key),
  load: createProjectFaviconImageLoader({ downscale: downscaleProjectFavicon }),
});
