import {
  createProjectFaviconCache,
  createProjectFaviconImageLoader,
  PROJECT_FAVICON_MAX_DATA_URL_LENGTH,
  PROJECT_FAVICON_THUMBNAIL_SIZE,
} from "@t3tools/client-runtime/project-favicon-cache";

import { createImageDatabase } from "./imageDatabase";
import { createImageDownscaler } from "./imageDownscaler";

export const projectFaviconCache = createProjectFaviconCache({
  storage: createImageDatabase("t3code:project-favicons", 2),
  load: createProjectFaviconImageLoader({
    downscale: createImageDownscaler(
      [PROJECT_FAVICON_THUMBNAIL_SIZE, PROJECT_FAVICON_THUMBNAIL_SIZE / 2],
      PROJECT_FAVICON_MAX_DATA_URL_LENGTH,
    ),
  }),
});
