import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ThreadAvatar as ThreadAvatarValue,
  ThreadAvatarAssetId,
} from "@t3tools/contracts/threadAvatarTag";
import { FolderCodeIcon } from "lucide-react";
import { memo, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { cn } from "~/lib/utils";
import { ProjectFavicon, type ProjectFaviconProject } from "./ProjectFavicon";

const SYNTHETIC_ENV_ID = "" as EnvironmentId;

function ThreadAvatarAssetImage(props: {
  readonly environmentId: EnvironmentId;
  readonly assetId: ThreadAvatarAssetId;
  readonly className?: string | undefined;
  readonly project: ProjectFaviconProject | null;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const state = useAssetUrlState(
    props.environmentId,
    props.environmentId ? { _tag: "thread-avatar", assetId: props.assetId } : null,
  );
  const url = state._tag === "Success" ? state.url : null;
  if (url !== null && failedUrl !== url) {
    return (
      <img
        key={url}
        src={url}
        alt=""
        decoding="async"
        className={cn("size-4 shrink-0 rounded-[25%] object-contain", props.className)}
        onError={() => setFailedUrl(url)}
      />
    );
  }
  if (props.project) {
    return <ProjectFavicon project={props.project} className={cn("size-4", props.className)} />;
  }
  return (
    <FolderCodeIcon className={cn("size-4 shrink-0 text-muted-foreground", props.className)} />
  );
}

/**
 * Renders a thread's custom avatar (emoji, Lucide icon + color, monogram + color,
 * server-stored SVG/image asset, or local image fallback) with an optional
 * smaller project favicon badge overlaid in the bottom-right corner.
 */
export const ThreadAvatar = memo(function ThreadAvatar(props: {
  readonly avatar: ThreadAvatarValue;
  readonly environmentId?: EnvironmentId | undefined;
  readonly project: ProjectFaviconProject | null;
  readonly showProjectBadge?: boolean;
  readonly className?: string;
  readonly iconClassName?: string;
  readonly badgeClassName?: string;
}) {
  const { avatar, project, showProjectBadge = true } = props;
  const environmentId = props.environmentId ?? project?.environmentId ?? SYNTHETIC_ENV_ID;

  let mainIcon: React.ReactNode;
  if (avatar.kind === "asset") {
    mainIcon = (
      <ThreadAvatarAssetImage
        environmentId={environmentId}
        assetId={avatar.assetId}
        project={project}
        className={props.iconClassName}
      />
    );
  } else if (avatar.kind === "image") {
    mainIcon = (
      <img
        src={avatar.dataUrl}
        alt=""
        decoding="async"
        className={cn("size-4 shrink-0 rounded-[25%] object-contain", props.iconClassName)}
      />
    );
  } else {
    const avatarProject: ProjectFaviconProject = {
      environmentId,
      workspaceRoot: "",
      title: "",
      faviconPath: null,
      projectIcon: avatar,
    };
    mainIcon = (
      <ProjectFavicon project={avatarProject} className={cn("size-4", props.iconClassName)} />
    );
  }

  return (
    <span
      data-testid="thread-avatar"
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center",
        showProjectBadge && project !== null ? "size-5" : "size-4",
        props.className,
      )}
    >
      {mainIcon}
      {showProjectBadge && project !== null ? (
        <span
          data-testid="thread-avatar-project-badge"
          className={cn(
            "pointer-events-none absolute -right-0.5 -bottom-0.5 flex size-2 items-center justify-center rounded-[25%] bg-sidebar ring-1 ring-sidebar",
            props.badgeClassName,
          )}
        >
          <ProjectFavicon project={project} className="size-2" />
        </span>
      ) : null}
    </span>
  );
});
