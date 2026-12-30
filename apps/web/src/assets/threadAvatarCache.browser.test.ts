import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadAvatarAssetId } from "@t3tools/contracts/threadAvatarTag";
import { createThreadAvatarCache } from "@t3tools/client-runtime/thread-avatar-cache";
import { expect, it } from "vite-plus/test";

import { createImageDatabase } from "./imageDatabase";
import { threadAvatarCache } from "./threadAvatarCache";

/** The cache as the next page load finds it, without a connection. */
const reload = async () => {
  const cache = createThreadAvatarCache({
    storage: createImageDatabase("z3:thread-avatars", 1),
    load: () => Promise.reject(new Error("offline")),
  });
  await cache.hydrate();
  return cache;
};

it("keeps an SVG as it is and a scaled down photo in the browser across page loads", async () => {
  const environmentId = EnvironmentId.make("remote");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><!--${"a".repeat(500 * 1024)}--></svg>`;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 800;
  const context = canvas.getContext("2d")!;
  const pixels = context.createImageData(800, 800);
  // Noise, which PNG cannot compress below the size that is kept as it is.
  let noise = 1;
  for (let i = 0; i < pixels.data.length; i++) {
    noise = (noise * 48_271) % 2_147_483_647;
    pixels.data[i] = i % 4 === 3 ? 255 : noise % 256;
  }
  context.putImageData(pixels, 0, 0);
  const photo = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
  expect(photo.size).toBeGreaterThan(128 * 1024);

  const save = async (thread: string, asset: string, blob: Blob) => {
    const target = {
      environmentId,
      threadId: ThreadId.make(thread),
      assetId: ThreadAvatarAssetId.make(asset),
    };
    const url = URL.createObjectURL(blob);
    await threadAvatarCache.resolve(target, url, new AbortController().signal);
    URL.revokeObjectURL(url);
    return target;
  };
  const svgThread = await save(
    "svg",
    "1111111111111111.svg",
    new Blob([svg], { type: "image/svg+xml" }),
  );
  const photoThread = await save("photo", "2222222222222222.png", photo);
  await threadAvatarCache.flush();

  const reloaded = await reload();
  const image = new Image();
  image.src = reloaded.peek(photoThread)!.dataUrl;
  await image.decode();
  expect(image.naturalWidth).toBe(192);
  expect(reloaded.peek(svgThread)?.dataUrl).toBe(`data:image/svg+xml;base64,${btoa(svg)}`);

  await threadAvatarCache.clearEnvironment(environmentId);
  expect((await reload()).peek(svgThread)).toBeNull();
});
