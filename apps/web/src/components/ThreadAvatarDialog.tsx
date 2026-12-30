import type { ProjectIconColor } from "@t3tools/contracts/project";
import type { SaveThreadAvatarInput, ThreadAvatar } from "@t3tools/contracts/threadAvatarTag";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useMessages } from "gt-react";
import { FileImageIcon, UploadIcon } from "lucide-react";
import { createElement, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { cn } from "~/lib/utils";
import { useTheme } from "../hooks/useTheme";
import { lucideIconByName } from "../lib/lucideIconByName";
import { deriveProjectIdentity } from "../projectIdentity";
import {
  filterProjectIconNames,
  firstEmoji,
  isValidProjectMonogram,
  PROJECT_EMOJIS,
  PROJECT_ICON_COLORS,
  projectIconColorClassName,
} from "../projectIconOptions";
import { assetEnvironment } from "../state/assets";
import { useAtomCommand } from "../state/use-atom-command";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import {
  getProjectFilePickerMatches,
  PROJECT_FILE_PICKER_RESULT_LIMIT,
} from "./files/ProjectFilePicker.logic";
import { useProjectFilePickerQuery } from "./files/projectFilesQueryState";
import { ProjectMonogram } from "./ProjectMonogram";
import { ProjectFaviconThumbnail } from "./settings/ProjectFaviconThumbnail";
import {
  cancelThreadAvatarDialogRequest,
  finishThreadAvatarDialog,
  getThreadAvatarDialogRequest,
  subscribeThreadAvatarDialogRequest,
  type ThreadAvatarDialogRequest,
} from "./threadAvatarDialogState";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { ScrollArea } from "./ui/scroll-area";
import { Toggle, ToggleGroup } from "./ui/toggle-group";

const DEFAULT_ICON = "bot";
const ACCEPTED_IMAGE_FILES = ".svg,.png,.webp,.ico,.jpg,.jpeg,.avif,.gif,.icns,image/*";

type AvatarDialogMode = "emoji" | "lucide" | "monogram" | "image";

type PendingImageChoice =
  | { readonly kind: "existing"; readonly avatar: ThreadAvatar }
  | { readonly kind: "workspaceFile"; readonly cwd: string; readonly path: string }
  | { readonly kind: "upload"; readonly fileName: string; readonly dataUrl: string }
  | { readonly kind: "svg"; readonly svg: string };

function normalizePreviewSvgDataUrl(raw: string): string | null {
  const trimmed = raw.trim();
  const openMatch = /<svg\b([^>]*)>/i.exec(trimmed);
  if (!openMatch || !/<\/svg>\s*$/i.test(trimmed)) return null;
  const attrs = openMatch[1] ?? "";
  const withXmlns = /\bxmlns\s*=/i.test(attrs)
    ? trimmed
    : `${trimmed.slice(0, openMatch.index + 4)} xmlns="http://www.w3.org/2000/svg"${trimmed.slice(openMatch.index + 4)}`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withXmlns)}`;
}

function PickerIcon({ name }: { name: string }) {
  const icon = lucideIconByName(name);
  return icon ? createElement(icon, { className: "size-5" }) : null;
}

function iconLabel(name: string): string {
  return name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function CurrentAssetPreview(props: {
  readonly request: ThreadAvatarDialogRequest;
  readonly choice: PendingImageChoice | null;
}) {
  const { request, choice } = props;
  const existingAssetId =
    choice?.kind === "existing" && choice.avatar.kind === "asset" ? choice.avatar.assetId : null;
  const existingAssetState = useAssetUrlState(
    request.environmentId ?? null,
    existingAssetId ? { _tag: "thread-avatar", assetId: existingAssetId } : null,
  );
  const workspacePreviewState = useAssetUrlState(
    request.environmentId ?? null,
    choice?.kind === "workspaceFile"
      ? { _tag: "draft-workspace-file", cwd: choice.cwd, path: choice.path }
      : null,
  );

  let src: string | null = null;
  let label = "No image selected";
  if (choice?.kind === "upload") {
    src = choice.dataUrl;
    label = choice.fileName;
  } else if (choice?.kind === "svg") {
    src = normalizePreviewSvgDataUrl(choice.svg);
    label = src ? "Custom SVG" : "Invalid SVG markup";
  } else if (choice?.kind === "workspaceFile") {
    src = workspacePreviewState._tag === "Success" ? workspacePreviewState.url : null;
    label = choice.path;
  } else if (choice?.kind === "existing") {
    if (choice.avatar.kind === "image") {
      src = choice.avatar.dataUrl;
      label = "Current image";
    } else if (choice.avatar.kind === "asset") {
      src = existingAssetState._tag === "Success" ? existingAssetState.url : null;
      label = choice.avatar.assetId;
    }
  }

  return (
    <div className="flex items-center gap-3 rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background">
        {src ? (
          <img src={src} alt="" className="size-7 rounded-[20%] object-contain" decoding="async" />
        ) : (
          <FileImageIcon className="size-4 text-muted-foreground" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium text-foreground">{label}</div>
        <div className="text-[11px] text-muted-foreground">
          SVG, PNG, WebP, ICO, JPG, AVIF, GIF, or ICNS
        </div>
      </div>
    </div>
  );
}

function ProjectImageList(props: {
  readonly request: ThreadAvatarDialogRequest;
  readonly query: string;
  readonly selectedPath: string | null;
  readonly onSelect: (path: string) => void;
}) {
  const { request, query, selectedPath, onSelect } = props;
  const { resolvedTheme } = useTheme();
  const enabled = Boolean(request.environmentId && request.projectCwd);
  const result = useProjectFilePickerQuery(
    enabled ? (request.environmentId ?? null) : null,
    enabled ? (request.projectCwd ?? null) : null,
    query,
    PROJECT_FILE_PICKER_RESULT_LIMIT,
    { imageOnly: true },
  );
  if (!enabled || !request.environmentId || !request.projectCwd) return null;
  const matches = getProjectFilePickerMatches(result.entries, result.matchedQuery).slice(0, 24);
  if (result.error) {
    return <p className="py-2 text-xs text-muted-foreground">{result.error}</p>;
  }
  if (matches.length === 0) {
    return (
      <p className="py-3 text-center text-xs text-muted-foreground">
        {result.isPending
          ? query.trim()
            ? "Searching project files…"
            : "Indexing project files…"
          : query.trim()
            ? "No matching image files."
            : "No image files found in this project."}
      </p>
    );
  }
  return (
    <div className="space-y-0.5 p-0.5">
      {matches.map((match) => (
        <button
          key={match.path}
          type="button"
          onClick={() => onSelect(match.path)}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-md border border-transparent px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            selectedPath === match.path && "border-border bg-accent",
          )}
        >
          <ProjectFaviconThumbnail
            cwd={request.projectCwd!}
            environmentId={request.environmentId!}
            fallback={<PierreEntryIcon pathValue={match.path} kind="file" theme={resolvedTheme} />}
            path={match.path}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-foreground">{match.name}</span>
            <span className="block truncate text-[11px] text-muted-foreground">{match.path}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

export function ThreadAvatarDialogHost() {
  const request = useSyncExternalStore(
    subscribeThreadAvatarDialogRequest,
    getThreadAvatarDialogRequest,
    () => null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves any pending dialog promise on unmount
  useEffect(() => () => cancelThreadAvatarDialogRequest(), []);
  return request ? <ThreadAvatarDialog request={request} /> : null;
}

function ThreadAvatarDialog({ request }: { readonly request: ThreadAvatarDialogRequest }) {
  const m = useMessages();
  const current = request.current;
  const automatic = deriveProjectIdentity(request.threadTitle || "Thread");
  const initialMode: AvatarDialogMode =
    current?.kind === "asset" || current?.kind === "image" ? "image" : (current?.kind ?? "emoji");
  const [mode, setMode] = useState<AvatarDialogMode>(initialMode);
  const [iconName, setIconName] = useState<string>(
    current?.kind === "lucide" ? current.name : DEFAULT_ICON,
  );
  const [color, setColor] = useState<ProjectIconColor>(
    current && (current.kind === "lucide" || current.kind === "monogram")
      ? current.color
      : automatic.color,
  );
  const [letters, setLetters] = useState(
    current?.kind === "monogram" ? current.text : automatic.monogram,
  );
  const [emoji, setEmoji] = useState(current?.kind === "emoji" ? current.emoji : "🤖");
  const [query, setQuery] = useState("");
  const [customEmoji, setCustomEmoji] = useState("");
  const [imageQuery, setImageQuery] = useState("");
  const [svgInput, setSvgInput] = useState("");
  const [imageChoice, setImageChoice] = useState<PendingImageChoice | null>(
    current?.kind === "asset" || current?.kind === "image"
      ? { kind: "existing", avatar: current }
      : null,
  );
  const [imageError, setImageError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const saveThreadAvatarAsset = useAtomCommand(assetEnvironment.saveThreadAvatar, {
    reportFailure: false,
  });

  const icons = filterProjectIconNames(query);
  const selectedColorClassName = projectIconColorClassName(color);
  const monogram = letters.normalize("NFKC").trim().toUpperCase();
  const validMonogram = isValidProjectMonogram(monogram);

  const hasValidImage =
    imageChoice !== null &&
    (imageChoice.kind !== "svg" || normalizePreviewSvgDataUrl(imageChoice.svg) !== null);
  const canSave =
    !isSaving && (mode === "monogram" ? validMonogram : mode === "image" ? hasValidImage : true);

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setImageError(null);
    if (file.name.toLowerCase().endsWith(".svg") || file.type === "image/svg+xml") {
      void file.text().then((text) => {
        if (normalizePreviewSvgDataUrl(text) === null) {
          setImageError("File does not look like valid <svg>…</svg> markup.");
          return;
        }
        setSvgInput(text);
        setImageChoice({ kind: "svg", svg: text });
      });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImageChoice({ kind: "upload", fileName: file.name, dataUrl: reader.result });
      }
    };
    reader.onerror = () => setImageError("Could not read the selected file.");
    reader.readAsDataURL(file);
  };

  const save = async () => {
    if (!canSave) return;
    if (mode === "monogram") {
      finishThreadAvatarDialog({ kind: "monogram", text: monogram, color });
      return;
    }
    if (mode === "lucide") {
      // Stored as an SVG asset, so clients without lucide (mobile) show it too. Offline,
      // read-only or an unknown name keeps the plain lucide tag.
      if (request.environmentId && request.canUploadAsset) {
        setIsSaving(true);
        const { lucideAvatarSvg } = await import("@t3tools/shared/lucideAvatar");
        const svg = lucideAvatarSvg(iconName, color);
        const result = svg
          ? await saveThreadAvatarAsset({
              environmentId: request.environmentId,
              input: { kind: "svg", svg },
            })
          : null;
        setIsSaving(false);
        if (result?._tag === "Success") {
          finishThreadAvatarDialog({ kind: "asset", assetId: result.value.assetId });
          return;
        }
      }
      finishThreadAvatarDialog({ kind: "lucide", name: iconName, color });
      return;
    }
    if (mode === "emoji") {
      finishThreadAvatarDialog({ kind: "emoji", emoji });
      return;
    }
    if (!imageChoice) return;
    if (imageChoice.kind === "existing") {
      finishThreadAvatarDialog(imageChoice.avatar);
      return;
    }

    const canUpload = Boolean(request.environmentId && request.canUploadAsset);
    if (canUpload && request.environmentId) {
      setIsSaving(true);
      setImageError(null);
      const payload: SaveThreadAvatarInput =
        imageChoice.kind === "svg"
          ? { kind: "svg", svg: imageChoice.svg }
          : imageChoice.kind === "workspaceFile"
            ? { kind: "workspaceFile", cwd: imageChoice.cwd, path: imageChoice.path }
            : { kind: "dataUrl", fileName: imageChoice.fileName, dataUrl: imageChoice.dataUrl };
      const result = await saveThreadAvatarAsset({
        environmentId: request.environmentId,
        input: payload,
      });
      setIsSaving(false);
      if (result._tag === "Success") {
        finishThreadAvatarDialog({ kind: "asset", assetId: result.value.assetId });
        return;
      }
      const error = squashAtomCommandFailure(result);
      setImageError(thrownErrorMessage(error, m) ?? "Failed to save avatar image.");
      return;
    }

    // Offline / read-only local fallback for inline SVG or uploaded data URLs.
    if (imageChoice.kind === "svg") {
      const dataUrl = normalizePreviewSvgDataUrl(imageChoice.svg);
      if (!dataUrl) {
        setImageError("Invalid SVG markup.");
        return;
      }
      finishThreadAvatarDialog({ kind: "image", dataUrl });
      return;
    }
    if (imageChoice.kind === "upload") {
      finishThreadAvatarDialog({ kind: "image", dataUrl: imageChoice.dataUrl });
      return;
    }
    setImageError("Connect to a writable server to use a project image file.");
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancelThreadAvatarDialogRequest();
      }}
    >
      <DialogPopup className="w-full sm:w-[32rem]">
        <DialogHeader>
          <DialogTitle>Choose thread avatar</DialogTitle>
          <DialogDescription>
            Choose an emoji, icon, monogram, SVG, or image for this thread.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex min-h-0 flex-col gap-3">
          <ToggleGroup
            aria-label="Avatar type"
            variant="segmented"
            value={[mode]}
            onValueChange={(next) => {
              const value = next[0];
              if (
                value === "lucide" ||
                value === "emoji" ||
                value === "monogram" ||
                value === "image"
              ) {
                setMode(value);
                setImageError(null);
              }
            }}
          >
            <Toggle value="emoji">Emoji</Toggle>
            <Toggle value="lucide">Icons</Toggle>
            <Toggle value="monogram">Monogram</Toggle>
            <Toggle value="image">Image / SVG</Toggle>
          </ToggleGroup>

          {mode === "lucide" || mode === "monogram" ? (
            <div>
              <div className="mb-2 text-xs font-medium text-muted-foreground">Color</div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Avatar color">
                {PROJECT_ICON_COLORS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-label={m(option.label)}
                    aria-pressed={color === option.value}
                    className={cn(
                      "flex size-6 items-center justify-center rounded-full border border-transparent outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      color === option.value && "border-foreground/64",
                    )}
                    onClick={() => setColor(option.value)}
                  >
                    <span className={cn("size-4 rounded-full", option.swatchClassName)} />
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {mode === "lucide" ? (
            <>
              <Input
                type="text"
                role="searchbox"
                value={query}
                aria-label="Search Lucide icons"
                placeholder="Search all Lucide icons"
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (
                    event.key !== "Escape" ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229
                  )
                    return;
                  if (!query && !event.repeat) return;
                  event.stopPropagation();
                  setQuery("");
                }}
              />
              <div className="h-64">
                <ScrollArea scrollFade>
                  {icons.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">
                      No icons found.
                    </p>
                  ) : (
                    <div className="grid grid-cols-8 gap-1 p-0.5 sm:grid-cols-10">
                      {icons.map((name) => (
                        <button
                          key={name}
                          type="button"
                          aria-label={iconLabel(name)}
                          aria-pressed={iconName === name}
                          className={cn(
                            "flex aspect-square items-center justify-center rounded-md border border-transparent outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            iconName === name && "border-border bg-accent",
                            selectedColorClassName,
                          )}
                          onClick={() => setIconName(name)}
                        >
                          <PickerIcon name={name} />
                        </button>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </div>
            </>
          ) : mode === "monogram" ? (
            <div className="flex items-center gap-4 py-2">
              <ProjectMonogram
                text={validMonogram ? monogram : automatic.monogram}
                color={color}
                className="size-12"
              />
              <div className="flex-1 space-y-2">
                <label htmlFor="thread-avatar-monogram" className="text-sm font-medium">
                  Letters
                </label>
                <Input
                  id="thread-avatar-monogram"
                  value={letters}
                  onChange={(event) => setLetters(event.currentTarget.value)}
                  aria-describedby="thread-avatar-monogram-hint"
                  aria-invalid={!validMonogram}
                  autoComplete="off"
                />
                <p id="thread-avatar-monogram-hint" className="text-xs text-muted-foreground">
                  One or two letters or numbers.
                </p>
              </div>
            </div>
          ) : mode === "image" ? (
            <div className="flex flex-col gap-3">
              <CurrentAssetPreview request={request} choice={imageChoice} />
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPTED_IMAGE_FILES}
                  className="hidden"
                  onChange={handleFileChange}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadIcon className="mr-1.5 size-3.5" />
                  Choose image file…
                </Button>
              </div>
              {request.environmentId && request.projectCwd ? (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-muted-foreground">
                    Or pick from {request.projectName || "project"} files
                  </div>
                  <Input
                    type="text"
                    role="searchbox"
                    value={imageQuery}
                    aria-label="Search project image files"
                    placeholder="Filter project images (.svg, .png, .ico…)"
                    onChange={(event) => setImageQuery(event.currentTarget.value)}
                  />
                  <div className="max-h-36 overflow-hidden rounded-md border border-border/60">
                    <ScrollArea scrollFade className="max-h-36">
                      <ProjectImageList
                        request={request}
                        query={imageQuery}
                        selectedPath={
                          imageChoice?.kind === "workspaceFile" ? imageChoice.path : null
                        }
                        onSelect={(selectedPath) => {
                          setImageError(null);
                          setImageChoice({
                            kind: "workspaceFile",
                            cwd: request.projectCwd!,
                            path: selectedPath,
                          });
                        }}
                      />
                    </ScrollArea>
                  </div>
                </div>
              ) : null}
              <div className="space-y-1.5">
                <label
                  htmlFor="thread-avatar-svg-input"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Or paste SVG markup
                </label>
                <textarea
                  id="thread-avatar-svg-input"
                  rows={3}
                  value={svgInput}
                  placeholder='<svg viewBox="0 0 24 24">…</svg>'
                  className="w-full resize-none rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setSvgInput(value);
                    setImageError(null);
                    if (value.trim().length > 0) {
                      setImageChoice({ kind: "svg", svg: value });
                    }
                  }}
                />
              </div>
              {imageError ? <p className="text-xs text-destructive">{imageError}</p> : null}
            </div>
          ) : (
            <>
              <ScrollArea scrollFade className="max-h-64">
                <div className="grid grid-cols-8 gap-1 p-0.5 sm:grid-cols-10">
                  {PROJECT_EMOJIS.map((option) => (
                    <button
                      key={option.emoji}
                      type="button"
                      aria-label={m(option.label)}
                      aria-pressed={emoji === option.emoji}
                      className={cn(
                        "flex aspect-square items-center justify-center rounded-md border border-transparent text-xl outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        emoji === option.emoji && "border-border bg-accent",
                      )}
                      onClick={() => setEmoji(option.emoji)}
                    >
                      {option.emoji}
                    </button>
                  ))}
                </div>
              </ScrollArea>
              <div>
                <div className="mb-2 text-xs font-medium text-muted-foreground">
                  Or paste any emoji
                </div>
                <Input
                  value={customEmoji}
                  aria-label="Custom emoji"
                  placeholder="Paste an emoji"
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setCustomEmoji(value);
                    const nextEmoji = firstEmoji(value);
                    if (nextEmoji) setEmoji(nextEmoji);
                  }}
                />
              </div>
            </>
          )}
        </DialogPanel>
        <DialogFooter>
          {current !== null ? (
            <Button
              type="button"
              variant="ghost"
              className="mr-auto text-destructive-foreground"
              onClick={() => finishThreadAvatarDialog(null)}
            >
              Remove avatar
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={cancelThreadAvatarDialogRequest}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void save()} disabled={!canSave}>
            {isSaving ? "Saving…" : "Save avatar"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
