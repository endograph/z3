import {
  encodeThreadAvatarTag,
  listThreadAvatarTags,
  resolveThreadAvatarFromTags,
  ThreadAvatar,
} from "@t3tools/contracts/threadAvatarTag";
import type { ThreadTag } from "@t3tools/contracts/threadTags";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

import {
  getLocalStorageItem,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "./hooks/useLocalStorage";

/** Dedicated localStorage key so stock clients never overwrite local fallback avatars. */
export const THREAD_AVATARS_STORAGE_KEY = "foxnet:thread-avatars:v1";

export interface ThreadAvatarsState {
  readonly version: 1;
  /** Per-thread local fallback avatar overrides: scopedThreadKey -> ThreadAvatar. */
  readonly avatars: Readonly<Record<string, ThreadAvatar>>;
}

export interface ResolvedThreadAvatar {
  readonly avatar: ThreadAvatar;
  readonly source: "explicit" | "title-emoji";
  /** Title with the leading emoji removed when `source === "title-emoji"`, otherwise original title. */
  readonly displayTitle: string;
}

const GRAPHEME_SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;
const LEADING_EMOJI_RE = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})/u;

/**
 * Extracts a leading emoji grapheme (e.g. "🦊 Fox" -> { emoji: "🦊", restTitle: "Fox" })
 * so threads renamed with a leading emoji get an automatic avatar without extra clicks.
 */
export function extractLeadingThreadEmoji(
  title: string,
): { readonly emoji: string; readonly restTitle: string } | null {
  const trimmed = title.trim();
  if (trimmed.length === 0) return null;
  let firstGrapheme: string | null = null;
  if (GRAPHEME_SEGMENTER !== null) {
    for (const seg of GRAPHEME_SEGMENTER.segment(trimmed)) {
      firstGrapheme = seg.segment;
      break;
    }
  } else {
    const match =
      /^(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*|\p{Regional_Indicator}{2})/u.exec(
        trimmed,
      );
    firstGrapheme = match ? match[0] : null;
  }
  if (!firstGrapheme || !LEADING_EMOJI_RE.test(firstGrapheme)) return null;
  return {
    emoji: firstGrapheme,
    restTitle: trimmed.slice(firstGrapheme.length).trimStart(),
  };
}

/**
 * Resolves a thread's effective avatar:
 * 1. Server `avatar:*` tag (synced across devices and settable by agents via `t3_thread_organize`).
 * 2. Local fallback override in `localStorage`.
 * 3. Leading emoji in the thread title.
 */
export function resolveThreadAvatar(
  avatars: Readonly<Record<string, ThreadAvatar>>,
  threadKey: string,
  title: string,
  tags?: ReadonlyArray<string> | undefined,
): ResolvedThreadAvatar | null {
  const fromTags = resolveThreadAvatarFromTags(tags);
  if (fromTags !== null) {
    return {
      avatar: fromTags,
      source: "explicit",
      displayTitle: title,
    };
  }
  const explicit = avatars[threadKey];
  if (explicit !== undefined) {
    return {
      avatar: explicit,
      source: "explicit",
      displayTitle: title,
    };
  }
  const leading = extractLeadingThreadEmoji(title);
  if (leading === null) return null;
  return {
    avatar: { kind: "emoji", emoji: leading.emoji },
    source: "title-emoji",
    displayTitle: leading.restTitle.length > 0 ? leading.restTitle : title,
  };
}

const StoredThreadAvatarsStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  avatars: Schema.Record(Schema.String, ThreadAvatar),
});

const decodeStoredThreadAvatarsState = Schema.decodeSync(
  Schema.fromJsonString(StoredThreadAvatarsStateSchema),
);

const DEFAULT_STATE: ThreadAvatarsState = {
  version: 1,
  avatars: {},
};

export function setThreadAvatarInState(
  state: ThreadAvatarsState,
  threadKey: string,
  avatar: ThreadAvatar | null,
): ThreadAvatarsState {
  if (avatar === null) {
    if (!(threadKey in state.avatars)) return state;
    const next = { ...state.avatars };
    delete next[threadKey];
    return { version: 1, avatars: next };
  }
  const existing = state.avatars[threadKey];
  if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(avatar)) {
    return state;
  }
  return {
    version: 1,
    avatars: {
      ...state.avatars,
      [threadKey]: avatar,
    },
  };
}

let cachedRaw: string | null | undefined = undefined;
let cachedState: ThreadAvatarsState = DEFAULT_STATE;

export function readThreadAvatarsState(): ThreadAvatarsState {
  const raw =
    typeof window !== "undefined" ? getLocalStorageItem(THREAD_AVATARS_STORAGE_KEY) : null;
  if (raw === cachedRaw) return cachedState;
  cachedRaw = raw;
  if (raw === null) {
    cachedState = DEFAULT_STATE;
    return cachedState;
  }
  try {
    const decoded = decodeStoredThreadAvatarsState(raw);
    cachedState = { version: 1, avatars: decoded.avatars };
  } catch {
    cachedState = DEFAULT_STATE;
  }
  return cachedState;
}

function writeThreadAvatarsState(next: ThreadAvatarsState): void {
  const serialized = JSON.stringify(next);
  cachedRaw = serialized;
  cachedState = next;
  writeLocalStorageValue(THREAD_AVATARS_STORAGE_KEY, serialized);
}

export function getThreadAvatar(
  threadKey: string,
  tags?: ReadonlyArray<string> | undefined,
): ThreadAvatar | null {
  return resolveThreadAvatarFromTags(tags) ?? readThreadAvatarsState().avatars[threadKey] ?? null;
}

export function setThreadAvatar(threadKey: string, avatar: ThreadAvatar | null): void {
  const current = readThreadAvatarsState();
  const next = setThreadAvatarInState(current, threadKey, avatar);
  if (next === current) return;
  writeThreadAvatarsState(next);
}

/**
 * Persists a thread avatar change. When a writable server connection is available,
 * writes the `avatar:*` tag via `thread.tag.set` (and clears any stale localStorage
 * fallback so server tags stay authoritative across devices). Falls back to
 * `localStorage` when read-only, offline, or when a server rejects the tag update.
 */
export async function saveThreadAvatar(input: {
  readonly threadKey: string;
  readonly currentTags: ReadonlyArray<string> | undefined;
  readonly avatar: ThreadAvatar | null;
  readonly setServerTag?:
    | ((tag: ThreadTag, tagged: boolean) => Promise<{ readonly _tag: string }>)
    | undefined;
}): Promise<void> {
  if (!input.setServerTag) {
    setThreadAvatar(input.threadKey, input.avatar);
    return;
  }
  const nextTag = input.avatar === null ? null : encodeThreadAvatarTag(input.avatar);
  if (input.avatar !== null && nextTag === null) {
    setThreadAvatar(input.threadKey, input.avatar);
    return;
  }
  const currentTags = input.currentTags ?? [];
  const staleTags = listThreadAvatarTags(currentTags).filter((tag) => tag !== nextTag);
  for (const tag of staleTags) {
    const removed = await input.setServerTag(tag, false);
    if (removed._tag !== "Success") {
      setThreadAvatar(input.threadKey, input.avatar);
      return;
    }
  }
  if (nextTag !== null && !currentTags.includes(nextTag)) {
    const added = await input.setServerTag(nextTag, true);
    if (added._tag !== "Success") {
      setThreadAvatar(input.threadKey, input.avatar);
      return;
    }
  }
  setThreadAvatar(input.threadKey, null);
}

function subscribeThreadAvatars(onChange: () => void): () => void {
  return subscribeLocalStorageKey(THREAD_AVATARS_STORAGE_KEY, onChange);
}

export function useThreadAvatars(): Readonly<Record<string, ThreadAvatar>> {
  return useSyncExternalStore(subscribeThreadAvatars, readThreadAvatarsState, () => DEFAULT_STATE)
    .avatars;
}

export function useThreadAvatar(
  threadKey: string,
  title: string,
  tags?: ReadonlyArray<string> | undefined,
): ResolvedThreadAvatar | null {
  const avatars = useThreadAvatars();
  return resolveThreadAvatar(avatars, threadKey, title, tags);
}
