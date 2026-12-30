/** Scales a bitmap down to the first of `sizes`, in pixels, whose data URL fits `maxLength`. */
export function createImageDownscaler(sizes: ReadonlyArray<number>, maxLength: number) {
  return async (
    image: { readonly mimeType: string; readonly bytes: Uint8Array<ArrayBuffer> },
    signal: AbortSignal,
  ) => {
    const bitmap = await createImageBitmap(new Blob([image.bytes], { type: image.mimeType }));
    try {
      signal.throwIfAborted();
      const canvas = document.createElement("canvas");
      for (const size of sizes) {
        const scale = Math.min(1, size / bitmap.width, size / bitmap.height);
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Canvas is unavailable.");
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/webp", 0.85);
        if (dataUrl.length <= maxLength) return dataUrl;
      }
      throw new Error("Image thumbnail exceeds the cache limit.");
    } finally {
      bitmap.close();
    }
  };
}
