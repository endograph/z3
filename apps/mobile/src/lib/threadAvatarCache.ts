import { createProjectFaviconImageLoader } from "@t3tools/client-runtime/project-favicon-cache";
import {
  createThreadAvatarCache,
  THREAD_AVATAR_MAX_BITMAP_DATA_URL_LENGTH,
  THREAD_AVATAR_THUMBNAIL_SIZE,
} from "@t3tools/client-runtime/thread-avatar-cache";

import { createImageStorage } from "./imageDatabase";
import { createImageDownscaler } from "./imageDownscaler";

export const threadAvatarCache = createThreadAvatarCache({
  // Rows saved by earlier versions of the app use the thread id too.
  storage: createImageStorage("thread-avatar", (_key, entry) => entry.threadId),
  load: createProjectFaviconImageLoader({
    maxBitmapDataUrlLength: THREAD_AVATAR_MAX_BITMAP_DATA_URL_LENGTH,
    downscale: createImageDownscaler(
      [THREAD_AVATAR_THUMBNAIL_SIZE, THREAD_AVATAR_THUMBNAIL_SIZE / 2],
      THREAD_AVATAR_MAX_BITMAP_DATA_URL_LENGTH,
    ),
  }),
});
