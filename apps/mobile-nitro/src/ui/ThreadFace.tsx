import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { resolveThreadAvatarFromTags } from "@t3tools/contracts/threadAvatarTag";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Image } from "nitro-ui-renderer";

import { threadAvatarImageAtom } from "../state/assets.ts";
import { faviconLoader, ProjectFavicon } from "./ProjectFavicon.tsx";
import { imageLoaderFor, svgImageLoaderFor } from "./RemoteImage.tsx";
import { isInlineSvgDataUrl } from "./dataImageUri.ts";
import { useTheme } from "./theme.ts";

export function ThreadFace({
  thread,
  project,
  size,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly project: EnvironmentProject | undefined;
  readonly size: number;
}) {
  const icon = resolveThreadAvatarFromTags(thread.source.tags);
  if (icon?.kind === "asset")
    return <UploadedFace thread={thread} assetId={icon.assetId} size={size} />;
  if (icon?.kind === "image")
    return (
      <Image
        image={
          isInlineSvgDataUrl(icon.dataUrl)
            ? svgImageLoaderFor(icon.dataUrl)
            : imageLoaderFor(icon.dataUrl)
        }
        resizeMode="contain"
        layout={{ width: size, height: size }}
      />
    );
  return (
    <ProjectFavicon
      environmentId={thread.environmentId}
      projectTitle={icon ? thread.title : (project?.title ?? thread.title)}
      workspaceRoot={project?.workspaceRoot ?? null}
      faviconPath={project?.faviconPath ?? null}
      projectIcon={icon ?? project?.projectIcon ?? null}
      size={size}
    />
  );
}

const noAvatar = Atom.make(null);

function UploadedFace({
  thread,
  assetId,
  size,
}: {
  thread: EnvironmentThreadShell;
  assetId: string;
  size: number;
}) {
  const environmentId = thread.environmentId;
  const scheme = useTheme().appearance;
  const url = useAtomValue(threadAvatarImageAtom({ environmentId, threadId: thread.id, assetId }));
  const result = useAtomValue(url ? faviconLoader({ url, scheme }) : noAvatar);
  return result && AsyncResult.isSuccess(result) ? (
    <Image image={result.value} resizeMode="contain" layout={{ width: size, height: size }} />
  ) : (
    <ProjectFavicon environmentId={environmentId} projectTitle={thread.title} size={size} />
  );
}
