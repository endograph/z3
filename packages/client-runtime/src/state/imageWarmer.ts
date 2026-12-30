import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import { resolveThreadAvatarFromTags } from "@t3tools/contracts/threadAvatarTag";
import { isProjectFaviconFallbackUrl } from "@t3tools/shared/projectFavicon";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { ProjectFaviconCache, ProjectFaviconTarget } from "../projectFaviconCache.ts";
import type { ThreadAvatarCache, ThreadAvatarTarget } from "../threadAvatarCache.ts";
import { enabledEnvironmentIds, type EnvironmentCatalogState } from "./connections.ts";
import type { EnvironmentShellStatus } from "./environmentShells.ts";
import { type AtomCommand, runAtomCommand } from "./runtime.ts";

/** Lets what is on screen load first after an environment connects. */
const FIRST_PASS_DELAY_MS = 3_000;
/** The list changes with every streamed update, and each pass reads all of it. */
const NEXT_PASS_DELAY_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
/** Each on a new connection: a failed download may work later, an image too large to keep never. */
const MAX_DOWNLOADS = 3;

/** The uploaded avatars of the listed threads, the most recently updated thread first. */
function wantedThreadAvatars(
  environmentId: EnvironmentId,
  threads: OrchestrationV2ShellSnapshot["threads"],
): ReadonlyArray<ThreadAvatarTarget> {
  return threads
    .flatMap((thread) => {
      const avatar = resolveThreadAvatarFromTags(thread.tags);
      return avatar?.kind === "asset"
        ? [
            {
              target: { environmentId, threadId: thread.id, assetId: avatar.assetId },
              updatedAt: DateTime.toEpochMillis(thread.updatedAt),
            },
          ]
        : [];
    })
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .map(({ target }) => target);
}

interface WarmedImage {
  readonly key: string;
  readonly resource: AssetResource;
  readonly isKept: () => boolean;
  readonly makeRoom: () => boolean;
  readonly save: (url: string, signal: AbortSignal) => Promise<unknown>;
}

/** One connection of an environment. The next connection starts over. */
interface WarmedEnvironment {
  readonly stop: AbortController;
  /** Images this connection gave no copy to keep. */
  readonly failed: Set<string>;
  snapshot: OrchestrationV2ShellSnapshot;
  timer: ReturnType<typeof setTimeout> | undefined;
  running: boolean;
}

/**
 * Saves the avatars of every listed thread and the icons of every listed project while their
 * environment is connected, whatever is on screen, so all of them show once it is offline. Each
 * environment loads one image at a time, between other work, and nothing that is already kept.
 * Returns the stop.
 */
export function startImageWarmer(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly shellStatusAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellStatus>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  /** `createAssetEnvironmentAtoms`' command of the same name. */
  readonly mintUrl: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: AssetResource },
    string | null,
    unknown
  >;
  readonly projectIcons: ProjectFaviconCache;
  /** Left out by a client that shows no thread avatars. */
  readonly threadAvatars?: ThreadAvatarCache;
  readonly whenIdle: () => Promise<void>;
}): () => void {
  const { projectIcons, threadAvatars } = input;
  const environments = new Map<EnvironmentId, WarmedEnvironment>();
  // Downloads in this session that left no image to keep. One on screen still loads itself.
  const downloads = new Map<string, number>();

  const listImages = (
    environmentId: EnvironmentId,
    snapshot: OrchestrationV2ShellSnapshot,
  ): ReadonlyArray<WarmedImage> => {
    const images: Array<WarmedImage> = [];
    if (threadAvatars !== undefined) {
      const targets = wantedThreadAvatars(environmentId, snapshot.threads);
      for (const target of targets) {
        images.push({
          key: JSON.stringify(["thread", environmentId, target.threadId, target.assetId]),
          resource: { _tag: "thread-avatar", assetId: target.assetId },
          isKept: () => threadAvatars.peek(target)?.assetId === target.assetId,
          makeRoom: () => threadAvatars.makeRoom(environmentId, targets),
          save: (url, signal) => threadAvatars.resolve(target, url, signal),
        });
      }
    }
    const targets = snapshot.projects
      .filter((project) => !project.projectIcon)
      .map(({ workspaceRoot, faviconPath }): ProjectFaviconTarget => ({
        environmentId,
        cwd: workspaceRoot,
        faviconPath,
      }));
    for (const target of targets) {
      const { cwd, faviconPath } = target;
      images.push({
        key: JSON.stringify(["project", environmentId, cwd, faviconPath || null]),
        resource: { _tag: "project-favicon", cwd, ...(faviconPath ? { path: faviconPath } : {}) },
        isKept: () => projectIcons.peek(target) !== null,
        makeRoom: () => projectIcons.makeRoom(environmentId, targets),
        save: (url, signal) => projectIcons.resolve(target, url, signal),
      });
    }
    return images;
  };

  const save = async (image: WarmedImage, url: string, stop: AbortSignal) => {
    const download = new AbortController();
    const abort = () => download.abort();
    // oxlint-disable-next-line effecttsgo/global-timers -- Atom subscriptions run outside an Effect runtime.
    const timeout = setTimeout(abort, DOWNLOAD_TIMEOUT_MS);
    stop.addEventListener("abort", abort);
    try {
      await image.save(url, download.signal);
    } finally {
      clearTimeout(timeout);
      stop.removeEventListener("abort", abort);
    }
  };

  const warm = async (environmentId: EnvironmentId, environment: WarmedEnvironment) => {
    const { signal } = environment.stop;
    await Promise.all([projectIcons.hydrate(), threadAvatars?.hydrate()]);
    for (const image of listImages(environmentId, environment.snapshot)) {
      if (image.isKept() || environment.failed.has(image.key)) continue;
      const attempts = downloads.get(image.key) ?? 0;
      if (attempts >= MAX_DOWNLOADS) continue;
      await input.whenIdle();
      if (signal.aborted) return;
      // It may have been shown, and kept, while this waited.
      if (image.isKept() || !image.makeRoom()) continue;
      const minted = await runAtomCommand(
        input.registry,
        input.mintUrl,
        { environmentId, input: image.resource },
        { reportFailure: false },
      );
      if (signal.aborted) return;
      if (minted._tag === "Failure" || minted.value === null) {
        environment.failed.add(image.key);
        continue;
      }
      await save(image, minted.value, signal);
      if (signal.aborted) return;
      if (image.isKept()) {
        downloads.delete(image.key);
        continue;
      }
      environment.failed.add(image.key);
      // The server says that the project has no icon, which another download would not change.
      const isMissing = isProjectFaviconFallbackUrl(minted.value);
      downloads.set(image.key, isMissing ? MAX_DOWNLOADS : attempts + 1);
    }
  };

  const schedule = (
    environmentId: EnvironmentId,
    environment: WarmedEnvironment,
    delayMs: number,
  ) => {
    if (environment.timer !== undefined || environment.running) return;
    // oxlint-disable-next-line effecttsgo/global-timers -- Atom subscriptions run outside an Effect runtime.
    environment.timer = setTimeout(() => {
      environment.timer = undefined;
      environment.running = true;
      const { snapshot } = environment;
      void warm(environmentId, environment)
        .catch(() => {})
        .finally(() => {
          environment.running = false;
          if (environment.stop.signal.aborted || environment.snapshot === snapshot) return;
          schedule(environmentId, environment, NEXT_PASS_DELAY_MS);
        });
    }, delayMs);
  };

  const stopEnvironment = (environmentId: EnvironmentId, environment: WarmedEnvironment) => {
    environment.stop.abort();
    clearTimeout(environment.timer);
    environments.delete(environmentId);
  };

  const liveSnapshotsAtom = Atom.make((get) => {
    const live = new Map<EnvironmentId, OrchestrationV2ShellSnapshot>();
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      if (get(input.shellStatusAtom(environmentId)) !== "live") continue;
      const snapshot = get(input.snapshotAtom(environmentId));
      if (snapshot !== null) live.set(environmentId, snapshot);
    }
    return live;
  }).pipe(Atom.withLabel("image-warmer:live-snapshots"));

  const stop = input.registry.subscribe(
    liveSnapshotsAtom,
    (live) => {
      for (const [environmentId, environment] of environments) {
        if (!live.has(environmentId)) stopEnvironment(environmentId, environment);
      }
      for (const [environmentId, snapshot] of live) {
        const known = environments.get(environmentId);
        if (known?.snapshot === snapshot) continue;
        const environment = known ?? {
          stop: new AbortController(),
          failed: new Set(),
          snapshot,
          timer: undefined,
          running: false,
        };
        environment.snapshot = snapshot;
        environments.set(environmentId, environment);
        schedule(environmentId, environment, known ? NEXT_PASS_DELAY_MS : FIRST_PASS_DELAY_MS);
      }
    },
    { immediate: true },
  );
  return () => {
    stop();
    for (const [environmentId, environment] of environments) {
      stopEnvironment(environmentId, environment);
    }
  };
}
