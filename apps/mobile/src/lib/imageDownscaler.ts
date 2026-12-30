/**
 * Scales a bitmap down to the first of `sizes`, in pixels, whose data URL fits `maxLength`.
 * expo-image encodes only through disk cache; remove the temporary frame after reading bytes.
 */
export function createImageDownscaler(sizes: ReadonlyArray<number>, maxLength: number) {
  return async (image: { readonly url: string }, signal: AbortSignal) => {
    const [{ Image }, { File }] = await Promise.all([
      import("expo-image"),
      import("expo-file-system"),
    ]);
    for (const size of sizes) {
      signal.throwIfAborted();
      const decoded = await Image.loadAsync(image.url, { maxWidth: size, maxHeight: size });
      const cacheKey = `t3-image-thumbnail:${size}:${image.url}`;
      try {
        signal.throwIfAborted();
        if (decoded.width > size || decoded.height > size) {
          throw new Error("Image was not resized.");
        }
        await Image.writeToCacheAsync(decoded, cacheKey);
        const path = await Image.getCachePathAsync(cacheKey);
        if (!path) throw new Error("Image thumbnail was not written.");
        const file = new File(path.startsWith("file:") ? path : `file://${path}`);
        try {
          if (file.size > maxLength) continue;
          const base64 = await file.base64();
          // SDWebImage chooses JPEG for opaque images and PNG for transparency; Glide always writes PNG.
          const mimeType = base64.startsWith("/9j/")
            ? "image/jpeg"
            : base64.startsWith("iVBORw0KGgo")
              ? "image/png"
              : null;
          if (!mimeType) throw new Error("Unsupported thumbnail encoding.");
          const dataUrl = `data:${mimeType};base64,${base64}`;
          if (dataUrl.length <= maxLength) return dataUrl;
        } finally {
          file.delete();
        }
      } finally {
        decoded.release();
      }
    }
    throw new Error("Image thumbnail exceeds the cache limit.");
  };
}
