import { startImageWarmer } from "@t3tools/client-runtime/state/image-warmer";
import * as Effect from "effect/Effect";

import { environmentCatalog } from "../connection/catalog";
import { waitUntilScrollIdle } from "../lib/list-scroll-activity";
import { projectFaviconDatabaseCache } from "../lib/projectFaviconDatabaseCache";
import { threadAvatarCache } from "../lib/threadAvatarCache";
import { assetEnvironment } from "./assets";
import { appAtomRegistry } from "./atom-registry";
import { environmentShell, environmentSnapshotAtom } from "./shell";

const whenIdle = async () => {
  await new Promise<void>((resolve) => {
    if (typeof globalThis.requestIdleCallback === "function") {
      globalThis.requestIdleCallback(() => resolve(), { timeout: 2_000 });
    } else {
      setTimeout(resolve, 100);
    }
  });
  await Effect.runPromise(waitUntilScrollIdle);
};

/** Saves the avatars and project icons of connected environments for when they are offline. */
export const installImageWarmer = () =>
  startImageWarmer({
    registry: appAtomRegistry,
    catalogValueAtom: environmentCatalog.catalogValueAtom,
    shellStatusAtom: environmentShell.statusAtom,
    snapshotAtom: environmentSnapshotAtom,
    mintUrl: assetEnvironment.mintUrl,
    projectIcons: projectFaviconDatabaseCache,
    threadAvatars: threadAvatarCache,
    whenIdle,
  });
