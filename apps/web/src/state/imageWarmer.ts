import { startImageWarmer } from "@t3tools/client-runtime/state/image-warmer";

import { projectFaviconCache } from "../assets/projectFaviconCache";
import { threadAvatarCache } from "../assets/threadAvatarCache";
import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "./assets";
import { environmentShell, environmentSnapshotAtom } from "./shell";

const whenIdle = () =>
  new Promise<void>((resolve) => {
    // Safari has no idle callbacks.
    if (typeof requestIdleCallback === "undefined") setTimeout(resolve, 100);
    else requestIdleCallback(() => resolve(), { timeout: 2_000 });
  });

/** Saves the avatars and project icons of connected environments for when they are offline. */
export const installImageWarmer = () =>
  startImageWarmer({
    registry: appAtomRegistry,
    catalogValueAtom: environmentCatalog.catalogValueAtom,
    shellStatusAtom: environmentShell.statusAtom,
    snapshotAtom: environmentSnapshotAtom,
    mintUrl: assetEnvironment.mintUrl,
    projectIcons: projectFaviconCache,
    threadAvatars: threadAvatarCache,
    whenIdle,
  });
