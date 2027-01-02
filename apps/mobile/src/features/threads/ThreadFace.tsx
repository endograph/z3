/**
 * Thread avatar face renderer for Z3's Bots UI (`PinnedBotsBar`, `GlobalStatusOrbHost`), backed
 * by the offline device cache in `lib/threadAvatarCache.ts`.
 */
import { useAtomValue } from "@effect/atom-react";
import { resolveThreadAvatarFromTags, type ThreadAvatar } from "@t3tools/contracts/threadAvatarTag";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveProjectFaviconColorScheme } from "@t3tools/shared/projectFaviconColorScheme";
import { Image } from "expo-image";
import * as Atom from "effect/reactivity/Atom";
import { memo, useMemo, useState } from "react";
import { View } from "react-native";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { projectAutoMonogram } from "../../lib/projectIcon";
import { threadAvatarImageAtom } from "../../state/assets";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

const NO_IMAGE_ATOM = Atom.make<string | null>(null);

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
  const assetImage = useAtomValue(
    assetId === null
      ? NO_IMAGE_ATOM
      : threadAvatarImageAtom({
          environmentId: thread.environmentId,
          threadId: thread.id,
          assetId,
        }),
  );

  if (assetId !== null) {
    return (
      <ImageFace
        environmentId={thread.environmentId}
        uri={assetImage}
        title={thread.title}
        size={size}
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
          // The avatar cache already keeps inline images on the device.
          cachePolicy={uri.startsWith("data:") ? "memory" : "memory-disk"}
          contentFit="contain"
          style={{
            width: props.size,
            height: props.size,
            borderRadius: props.size * 0.2,
            opacity: loaded ? 1 : 0,
          }}
          onLoad={() => setLoaded(true)}
        />
      ) : null}
    </View>
  );
}
