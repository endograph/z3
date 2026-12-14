import { SaveThreadAvatarError, ThreadAvatarAssetId } from "@t3tools/contracts/threadAvatarTag";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { isProjectFaviconPath } from "@t3tools/shared/projectFavicon";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const MAX_SVG_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const ALLOWED_EXTENSIONS = new Set([
  "avif",
  "gif",
  "icns",
  "ico",
  "jpeg",
  "jpg",
  "png",
  "svg",
  "webp",
]);

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/avif": "avif",
  "image/gif": "gif",
  "image/icns": "icns",
  "image/x-icns": "icns",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/svg+xml": "svg",
  "image/webp": "webp",
};

const decodeAssetId = Schema.decodeUnknownOption(ThreadAvatarAssetId);

export function threadAvatarsDir(stateDir: string): string {
  return path.join(stateDir, "thread-avatars");
}

export function resolveThreadAvatarAssetPath(stateDir: string, assetId: string): string | null {
  const valid = decodeAssetId(assetId);
  if (Option.isNone(valid)) return null;
  return path.join(threadAvatarsDir(stateDir), valid.value);
}

/**
 * Validates SVG markup and guarantees `xmlns="http://www.w3.org/2000/svg"` on
 * the root `<svg>` element so browsers always render it inside `<img>`.
 */
export function normalizeThreadAvatarSvg(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || Buffer.byteLength(trimmed, "utf8") > MAX_SVG_BYTES) {
    return null;
  }
  const openMatch = /<svg\b([^>]*)>/i.exec(trimmed);
  if (!openMatch || !/<\/svg>\s*$/i.test(trimmed)) {
    return null;
  }
  const attrs = openMatch[1] ?? "";
  if (/\bxmlns\s*=/i.test(attrs)) {
    return trimmed;
  }
  const insertAt = openMatch.index + 4;
  return `${trimmed.slice(0, insertAt)} xmlns="http://www.w3.org/2000/svg"${trimmed.slice(insertAt)}`;
}

export function saveThreadAvatarBytes(
  stateDir: string,
  bytes: Uint8Array,
  rawExt: string,
): ThreadAvatarAssetId {
  const ext = rawExt.replace(/^\./, "").toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new SaveThreadAvatarError({ message: `Unsupported avatar image type ".${ext}".` });
  }
  const maxBytes = ext === "svg" ? MAX_SVG_BYTES : MAX_IMAGE_BYTES;
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new SaveThreadAvatarError({
      message: `Avatar image must be between 1 byte and ${Math.round(maxBytes / 1024)} KB.`,
    });
  }
  const hash = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const candidate = `${hash}.${ext}`;
  const valid = decodeAssetId(candidate);
  if (Option.isNone(valid)) {
    throw new SaveThreadAvatarError({ message: "Could not allocate avatar asset id." });
  }
  const dir = threadAvatarsDir(stateDir);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, valid.value);
  if (!fs.existsSync(target)) {
    const tmp = `${target}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, target);
  }
  return valid.value;
}

export function saveThreadAvatarSvg(stateDir: string, rawSvg: string): ThreadAvatarAssetId {
  const normalized = normalizeThreadAvatarSvg(rawSvg);
  if (normalized === null) {
    throw new SaveThreadAvatarError({
      message: "Invalid SVG markup: expected an <svg>…</svg> document under 512 KB.",
    });
  }
  return saveThreadAvatarBytes(stateDir, Buffer.from(normalized, "utf8"), "svg");
}

export function saveThreadAvatarDataUrl(
  stateDir: string,
  fileName: string,
  dataUrl: string,
): ThreadAvatarAssetId {
  const match = /^data:([^;,]+)((?:;[^;,]+)*),(.*)$/is.exec(dataUrl.trim());
  if (!match) {
    throw new SaveThreadAvatarError({ message: "Invalid image data URL." });
  }
  const mime = (match[1] ?? "").trim().toLowerCase();
  const params = (match[2] ?? "").toLowerCase();
  const payload = match[3] ?? "";
  const isBase64 = params.split(";").some((part) => part.trim() === "base64");

  const fileExt = path.extname(fileName).replace(/^\./, "").toLowerCase();
  const ext = ALLOWED_EXTENSIONS.has(fileExt) ? fileExt : MIME_TO_EXT[mime];
  if (!ext) {
    throw new SaveThreadAvatarError({
      message: `Unsupported avatar image format (${fileName || mime}).`,
    });
  }

  let bytes: Buffer;
  try {
    bytes = isBase64
      ? Buffer.from(payload, "base64")
      : Buffer.from(decodeURIComponent(payload), "utf8");
  } catch {
    throw new SaveThreadAvatarError({ message: "Could not decode avatar image payload." });
  }

  if (ext === "svg") {
    return saveThreadAvatarSvg(stateDir, bytes.toString("utf8"));
  }
  return saveThreadAvatarBytes(stateDir, bytes, ext);
}

export function saveThreadAvatarFromFile(
  stateDir: string,
  requestedPath: string,
  baseDir?: string | null,
): ThreadAvatarAssetId {
  const trimmed = requestedPath.trim();
  if (trimmed.length === 0) {
    throw new SaveThreadAvatarError({ message: "Avatar file path cannot be empty." });
  }
  const expanded =
    trimmed === "~" || trimmed.startsWith("~/")
      ? path.join(os.homedir(), trimmed.slice(2))
      : trimmed;
  let resolved: string;
  if (path.isAbsolute(expanded)) {
    resolved = path.resolve(expanded);
  } else if (baseDir) {
    resolved = path.resolve(baseDir, expanded);
  } else {
    throw new SaveThreadAvatarError({
      message: "Relative avatar file path requires a workspace directory.",
    });
  }
  if (!isProjectFaviconPath(resolved)) {
    throw new SaveThreadAvatarError({
      message:
        "Avatar file must be a supported image format (.svg, .png, .webp, .ico, .jpg, .jpeg, .avif, .gif, .icns).",
    });
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new SaveThreadAvatarError({ message: `Avatar file not found: ${requestedPath}` });
  }
  if (!stat.isFile()) {
    throw new SaveThreadAvatarError({ message: `Avatar path is not a file: ${requestedPath}` });
  }
  const ext = path.extname(resolved).replace(/^\./, "").toLowerCase();
  const maxBytes = ext === "svg" ? MAX_SVG_BYTES : MAX_IMAGE_BYTES;
  if (stat.size === 0 || stat.size > maxBytes) {
    throw new SaveThreadAvatarError({
      message: `Avatar file must be between 1 byte and ${Math.round(maxBytes / 1024)} KB.`,
    });
  }
  const bytes = fs.readFileSync(resolved);
  if (ext === "svg") {
    return saveThreadAvatarSvg(stateDir, bytes.toString("utf8"));
  }
  return saveThreadAvatarBytes(stateDir, bytes, ext);
}
