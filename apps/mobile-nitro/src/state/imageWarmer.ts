import { startImageWarmer } from "@t3tools/client-runtime/state/image-warmer";

import { projectIconCache, threadAvatarCache } from "../connection/projectIcons.ts";
import { waitForScrollIdle } from "../ui/uikit.ts";
import { assetEnvironment } from "./assets.ts";
import { environmentCatalog, environmentShell, environmentSnapshotAtom } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";

/** Saves the thread avatars and project icons of connected environments for when they are offline. */
export const installImageWarmer = () =>
  startImageWarmer({
    registry: appAtomRegistry,
    catalogValueAtom: environmentCatalog.catalogValueAtom,
    shellStatusAtom: environmentShell.statusAtom,
    snapshotAtom: environmentSnapshotAtom,
    mintUrl: assetEnvironment.mintUrl,
    projectIcons: projectIconCache,
    threadAvatars: threadAvatarCache,
    whenIdle: async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      await waitForScrollIdle();
    },
  });
