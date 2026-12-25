/**
 * Thread avatar face renderer for Z3's Bots UI (`PinnedBotsBar`, `GlobalStatusOrbHost`), backed
 * by the offline device cache in `lib/threadAvatarCache.ts`.
 */
import { resolveThreadAvatarFromTags, type ThreadAvatar } from "@t3tools/contracts/threadAvatarTag";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveProjectFaviconColorScheme } from "@t3tools/shared/projectFaviconColorScheme";
import { Image } from "expo-image";
import { memo, useEffect, useMemo, useState } from "react";
import { View } from "react-native";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { projectAutoMonogram } from "../../lib/projectIcon";
import {
  forgetThreadAvatar,
  rememberThreadAvatar,
  useCachedThreadAvatar,
} from "../../lib/threadAvatarCache";
import { useAssetUrl } from "../../state/assets";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

/** Faces and the `+N` count; when overflowing, the last slot becomes the chip. */
export function facepileLayout(total: number, maxSlots: number) {
  if (total <= 0) return { visibleCount: 0, overflowCount: 0 };
  const slots = Math.max(1, Math.floor(maxSlots));
  if (total <= slots) return { visibleCount: total, overflowCount: 0 };
  return { visibleCount: slots - 1, overflowCount: total - (slots - 1) };
}

/**
 * A thread's avatar: its `avatar:*` tag, else its project's icon, else a folder. An uploaded
 * avatar is kept on the device (`lib/threadAvatarCache.ts`), so it still shows while the
 * thread's environment is offline.
 */
export const ThreadFace = memo(function ThreadFace(props: {
  readonly thread: EnvironmentThreadShell;
  readonly project: EnvironmentProject | null;
  readonly size: number;
}) {
  const { thread, project, size } = props;
  const avatar: ThreadAvatar | null = resolveThreadAvatarFromTags(thread.source?.tags);
  const assetId = avatar?.kind === "asset" ? avatar.assetId : null;
  const cached = useCachedThreadAvatar(thread.environmentId, thread.id);
  // Asset ids are content hashes: a kept copy of this asset is the asset.
  const cachedCurrent = cached !== null && cached.assetId === assetId;
  const fetchAsset = assetId !== null && !cachedCurrent;
  const assetUrl = useAssetUrl(
    fetchAsset ? thread.environmentId : null,
    fetchAsset ? { _tag: "thread-avatar", assetId } : null,
  );
  const hasCached = cached !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- evicts stale cached avatar from the mobile database when a thread clears its uploaded asset tag
  useEffect(() => {
    if (assetId === null && hasCached) forgetThreadAvatar(thread.environmentId, thread.id);
  }, [assetId, hasCached, thread.environmentId, thread.id]);

  if (assetId !== null) {
    // Until the current asset loads (or while offline), the last known one.
    const uri = cachedCurrent ? cached.dataUrl : (assetUrl ?? cached?.dataUrl ?? null);
    return (
      <ImageFace
        environmentId={thread.environmentId}
        uri={uri}
        title={thread.title}
        size={size}
        onLoad={
          assetUrl !== null && uri === assetUrl
            ? () => rememberThreadAvatar(thread.environmentId, thread.id, assetId, assetUrl)
            : undefined
        }
      />
    );
  }
  if (avatar?.kind === "image") {
    return (
      <ImageFace
        environmentId={thread.environmentId}
        uri={avatar.dataUrl}
        title={thread.title}
        size={size}
      />
    );
  }
  if (avatar && avatar.kind !== "asset") {
    // A lucide avatar shows as a monogram here (the app has no lucide set); servers with the
    // thread-avatars patch store new lucide avatars as SVG assets instead.
    return (
      <ProjectFavicon
        environmentId={thread.environmentId}
        projectIcon={avatar}
        projectTitle={thread.title}
        size={size}
      />
    );
  }
  if (project) {
    return (
      <ProjectFavicon
        environmentId={project.environmentId}
        workspaceRoot={project.workspaceRoot}
        faviconPath={project.faviconPath}
        projectIcon={project.projectIcon}
        projectTitle={project.title}
        size={size}
      />
    );
  }
  return (
    <SymbolView
      name={{ ios: "folder.fill", android: "folder" }}
      size={size}
      tintColorClassName="accent-icon-subtle"
      type="monochrome"
    />
  );
});

function ImageFace(props: {
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly uri: string | null;
  readonly title: string;
  readonly size: number;
  readonly onLoad?: (() => void) | undefined;
}) {
  const [loaded, setLoaded] = useState(false);
  const fallback = projectAutoMonogram(props.title);
  // An SVG with light and dark colours (lucide avatars are) follows the app's theme, as project
  // icons do. Only inline (cached) SVGs can be rewritten; a remote one uses its default colours.
  const { themeAppearance } = useAppearancePreferences();
  const uri = useMemo(
    () => (props.uri ? resolveProjectFaviconColorScheme(props.uri, themeAppearance) : null),
    [props.uri, themeAppearance],
  );
  return (
    <View style={{ width: props.size, height: props.size }}>
      {!loaded && fallback ? (
        <View style={{ position: "absolute" }}>
          <ProjectFavicon
            environmentId={props.environmentId}
            projectIcon={fallback}
            projectTitle={props.title}
            size={props.size}
          />
        </View>
      ) : null}
      {uri ? (
        <Image
          source={{ uri }}
          cachePolicy="memory-disk"
          contentFit="contain"
          style={{
            width: props.size,
            height: props.size,
            borderRadius: props.size * 0.2,
            opacity: loaded ? 1 : 0,
          }}
          onLoad={() => {
            setLoaded(true);
            props.onLoad?.();
          }}
        />
      ) : null}
    </View>
  );
}
