import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProjectIconOverride } from "./project.ts";
import { ThreadTag } from "./threadTags.ts";

/** Prefix for thread avatar tags stored via `thread.tag.set`. */
export const THREAD_AVATAR_TAG_PREFIX = "avatar:";

/** Content-addressed image/SVG avatar stored on the server under `<stateDir>/thread-avatars/`. */
export const ThreadAvatarAssetId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(48),
  Schema.isPattern(/^[a-f0-9]{16}\.(?:avif|gif|icns|ico|jpe?g|png|svg|webp)$/),
);
export type ThreadAvatarAssetId = typeof ThreadAvatarAssetId.Type;

export const ThreadAvatarAsset = Schema.Struct({
  kind: Schema.Literal("asset"),
  assetId: ThreadAvatarAssetId,
});
export type ThreadAvatarAsset = typeof ThreadAvatarAsset.Type;

/** Local offline fallback for data-URL images when a server upload is unavailable. */
export const ThreadAvatarImage = Schema.Struct({
  kind: Schema.Literal("image"),
  dataUrl: TrimmedNonEmptyString.check(
    Schema.isMaxLength(262_144),
    Schema.isPattern(
      /^data:image\/(?:svg\+xml|png|webp|x-icon|vnd\.microsoft\.icon|jpeg|jpg|avif|gif)(?:;charset=[^;,]+)?(?:;base64)?,/i,
    ),
  ),
});
export type ThreadAvatarImage = typeof ThreadAvatarImage.Type;

export const ThreadAvatar = Schema.Union([
  ProjectIconOverride,
  ThreadAvatarAsset,
  ThreadAvatarImage,
]);
export type ThreadAvatar = typeof ThreadAvatar.Type;

export const SaveThreadAvatarInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("svg"),
    svg: TrimmedNonEmptyString.check(Schema.isMaxLength(524_288)),
  }),
  Schema.Struct({
    kind: Schema.Literal("dataUrl"),
    fileName: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
    dataUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(7_500_000)),
  }),
  Schema.Struct({
    kind: Schema.Literal("workspaceFile"),
    cwd: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
    path: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  }),
]);
export type SaveThreadAvatarInput = typeof SaveThreadAvatarInput.Type;

export const SaveThreadAvatarResult = Schema.Struct({
  assetId: ThreadAvatarAssetId,
});
export type SaveThreadAvatarResult = typeof SaveThreadAvatarResult.Type;

export class SaveThreadAvatarError extends Schema.TaggedError<SaveThreadAvatarError>()(
  "SaveThreadAvatarError",
  {
    message: Schema.String,
  },
) {}

const decodeThreadTag = Schema.decodeUnknownOption(ThreadTag);
const decodeThreadAvatar = Schema.decodeUnknownOption(ThreadAvatar);

export function isThreadAvatarTag(tag: string): boolean {
  return tag.startsWith(THREAD_AVATAR_TAG_PREFIX);
}

/**
 * Encodes a thread avatar override into a valid `ThreadTag` (<= 64 chars, single line).
 * Returns `null` if the avatar cannot be encoded as a valid `ThreadTag` (such as an inline data URL).
 */
export function encodeThreadAvatarTag(avatar: ThreadAvatar): ThreadTag | null {
  const validated = decodeThreadAvatar(avatar);
  if (Option.isNone(validated)) return null;
  const value = validated.value;
  let raw: string;
  switch (value.kind) {
    case "emoji":
      raw = `${THREAD_AVATAR_TAG_PREFIX}emoji:${value.emoji}`;
      break;
    case "lucide":
      raw = `${THREAD_AVATAR_TAG_PREFIX}lucide:${value.color}:${value.name}`;
      break;
    case "monogram":
      raw = `${THREAD_AVATAR_TAG_PREFIX}monogram:${value.color}:${value.text}`;
      break;
    case "asset":
      raw = `${THREAD_AVATAR_TAG_PREFIX}asset:${value.assetId}`;
      break;
    case "image":
      return null;
  }
  return Option.getOrNull(decodeThreadTag(raw));
}

/**
 * Decodes an `avatar:*` thread tag back into a validated `ThreadAvatar`.
 * Returns `null` for non-avatar or malformed tags.
 */
export function decodeThreadAvatarTag(tag: string): ThreadAvatar | null {
  if (!tag.startsWith(THREAD_AVATAR_TAG_PREFIX)) return null;
  const rest = tag.slice(THREAD_AVATAR_TAG_PREFIX.length);
  if (rest.startsWith("emoji:")) {
    return Option.getOrNull(
      decodeThreadAvatar({
        kind: "emoji",
        emoji: rest.slice("emoji:".length),
      }),
    );
  }
  if (rest.startsWith("lucide:")) {
    const body = rest.slice("lucide:".length);
    const sep = body.indexOf(":");
    if (sep <= 0) return null;
    return Option.getOrNull(
      decodeThreadAvatar({
        kind: "lucide",
        color: body.slice(0, sep),
        name: body.slice(sep + 1),
      }),
    );
  }
  if (rest.startsWith("monogram:")) {
    const body = rest.slice("monogram:".length);
    const sep = body.indexOf(":");
    if (sep <= 0) return null;
    return Option.getOrNull(
      decodeThreadAvatar({
        kind: "monogram",
        color: body.slice(0, sep),
        text: body.slice(sep + 1),
      }),
    );
  }
  if (rest.startsWith("asset:")) {
    return Option.getOrNull(
      decodeThreadAvatar({
        kind: "asset",
        assetId: rest.slice("asset:".length),
      }),
    );
  }
  return null;
}

/**
 * Returns the effective avatar from a thread's server tags, preferring the last
 * valid `avatar:*` tag if more than one is present.
 */
export function resolveThreadAvatarFromTags(
  tags: ReadonlyArray<string> | undefined,
): ThreadAvatar | null {
  if (!tags || tags.length === 0) return null;
  for (let i = tags.length - 1; i >= 0; i -= 1) {
    const decoded = decodeThreadAvatarTag(tags[i]!);
    if (decoded !== null) return decoded;
  }
  return null;
}

/** Lists all valid `ThreadTag` entries on a thread that carry the `avatar:` prefix. */
export function listThreadAvatarTags(
  tags: ReadonlyArray<string> | undefined,
): ReadonlyArray<ThreadTag> {
  if (!tags || tags.length === 0) return [];
  const result: Array<ThreadTag> = [];
  for (const tag of tags) {
    if (!isThreadAvatarTag(tag)) continue;
    const valid = decodeThreadTag(tag);
    if (Option.isSome(valid)) {
      result.push(valid.value);
    }
  }
  return result;
}
