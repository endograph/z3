import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadAvatar } from "@t3tools/contracts/threadAvatarTag";

/**
 * Result of the thread avatar picker dialog:
 * - `ThreadAvatar`: user saved an avatar
 * - `null`: user clicked Remove avatar
 * - `undefined`: user cancelled
 */
export type ThreadAvatarDialogResult = ThreadAvatar | null | undefined;

export interface ThreadAvatarDialogRequest {
  readonly threadTitle: string;
  readonly current: ThreadAvatar | null;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly projectCwd?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly canUploadAsset?: boolean | undefined;
  readonly resolve: (result: ThreadAvatarDialogResult) => void;
}

let currentRequest: ThreadAvatarDialogRequest | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function getThreadAvatarDialogRequest(): ThreadAvatarDialogRequest | null {
  return currentRequest;
}

export function subscribeThreadAvatarDialogRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function cancelThreadAvatarDialogRequest(): void {
  const active = currentRequest;
  if (active === null) return;
  currentRequest = null;
  notify();
  active.resolve(undefined);
}

export function finishThreadAvatarDialog(result: ThreadAvatar | null): void {
  const active = currentRequest;
  if (active === null) return;
  currentRequest = null;
  notify();
  active.resolve(result);
}

export function requestThreadAvatar(input: {
  readonly threadTitle: string;
  readonly current: ThreadAvatar | null;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly projectCwd?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly canUploadAsset?: boolean | undefined;
}): Promise<ThreadAvatarDialogResult> {
  cancelThreadAvatarDialogRequest();
  return new Promise((resolve) => {
    currentRequest = {
      threadTitle: input.threadTitle,
      current: input.current,
      environmentId: input.environmentId,
      threadId: input.threadId,
      projectCwd: input.projectCwd,
      projectName: input.projectName,
      canUploadAsset: input.canUploadAsset,
      resolve,
    };
    notify();
  });
}
