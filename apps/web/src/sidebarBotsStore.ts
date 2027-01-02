/**
 * Live first-class Bots store: reads `bot` (and legacy `group:bots`) tags from app atoms, persists
 * collapsed state + offline pending writes in localStorage, and auto-migrates legacy `group:bots`.
 * The bots' order lives in the same record; `createBotOrder` sends it.
 */
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { hasLegacyBotsGroupTag, planBotTagChanges } from "@t3tools/contracts/botThreads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentPresentation } from "@t3tools/client-runtime/connection";
import { createBotOrder } from "@t3tools/client-runtime/state/bot-order";
import type { LocalBotOrder } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ThreadMoveDestination } from "@t3tools/client-runtime/state/thread-order";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useSyncExternalStore } from "react";

import { subscribeLocalStorageKey, writeLocalStorageValue } from "./hooks/useLocalStorage";
import { getClientSettings, useClientSettings } from "./hooks/useSettings";
import { appAtomRegistry } from "./rpc/atomRegistry";
import {
  decodeLocalSidebarBotsState,
  EMPTY_LOCAL_SIDEBAR_BOTS_STATE,
  PENDING_BOT_ASSIGNMENT_MAX_AGE_MS,
  prunePendingBotAssignments,
  resolveIsBotThread,
  setLocalBotOrder,
  setLocalBotsCollapsed,
  setPendingBotAssignments,
  SIDEBAR_BOTS_STORAGE_KEY,
  sidebarBotsThreadKey,
  StoredLocalSidebarBotsStateSchema,
  type LocalSidebarBotsState,
} from "./sidebarBots";
import { registerSidebarBotsActions } from "./sidebarBotsActions";
import { useQuietThreadShells } from "./state/entities";
import { invitedEnvironmentsAtom, sharedEnvironmentsAtom } from "./state/multiplayer";
import { environmentPresentations, environmentSummaries } from "./state/presentation";
import { serverEnvironment } from "./state/server";
import { environmentSession, readEnvironmentScope } from "./state/session";
import {
  environmentThreadShells,
  multiplayerEnvironment,
  threadEnvironment,
} from "./state/threads";

const RETRY_AFTER_MS = 60_000;

type Presentations = ReadonlyMap<EnvironmentId, EnvironmentPresentation>;

let cachedRaw: string | null | undefined;
let cachedLocal: LocalSidebarBotsState = EMPTY_LOCAL_SIDEBAR_BOTS_STATE;

function readRaw(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function readLocalSidebarBotsState(): LocalSidebarBotsState {
  const raw = readRaw(SIDEBAR_BOTS_STORAGE_KEY);
  if (raw === cachedRaw) return cachedLocal;
  cachedRaw = raw;
  if (raw === null) {
    cachedLocal = EMPTY_LOCAL_SIDEBAR_BOTS_STATE;
    return cachedLocal;
  }
  try {
    cachedLocal = decodeLocalSidebarBotsState(raw);
  } catch (error) {
    console.error("[SIDEBAR BOTS] Could not decode stored bot state.", error);
    cachedLocal = EMPTY_LOCAL_SIDEBAR_BOTS_STATE;
  }
  return cachedLocal;
}

function updateLocalSidebarBotsState(
  updater: (current: LocalSidebarBotsState) => LocalSidebarBotsState,
): LocalSidebarBotsState {
  const current = readLocalSidebarBotsState();
  const next = updater(current);
  if (next === current) return current;
  writeLocalStorageValue(
    SIDEBAR_BOTS_STORAGE_KEY,
    next,
    EMPTY_LOCAL_SIDEBAR_BOTS_STATE,
    StoredLocalSidebarBotsStateSchema,
  );
  cachedRaw = readRaw(SIDEBAR_BOTS_STORAGE_KEY);
  cachedLocal = next;
  return next;
}

function subscribeLocal(onChange: () => void): () => void {
  return subscribeLocalStorageKey(SIDEBAR_BOTS_STORAGE_KEY, onChange);
}

function readPresentations(): Presentations {
  return appAtomRegistry.get(environmentPresentations.presentationsAtom);
}

function readThreads(): ReadonlyArray<EnvironmentThreadShell> {
  return appAtomRegistry.get(environmentThreadShells.quietThreadShellsAtom);
}

let memo: {
  local: LocalSidebarBotsState;
  threads: ReadonlyArray<EnvironmentThreadShell>;
  botKeys: ReadonlySet<string>;
} | null = null;

function botKeysOf(
  local: LocalSidebarBotsState,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlySet<string> {
  if (memo !== null && memo.local === local && memo.threads === threads) {
    return memo.botKeys;
  }
  const botKeys = new Set<string>();
  for (const thread of threads) {
    const key = sidebarBotsThreadKey(thread);
    if (resolveIsBotThread(thread.source?.tags, local.pending[key])) {
      botKeys.add(key);
    }
  }
  memo = { local, threads, botKeys };
  return botKeys;
}

const tagWriteAttemptedAt = new Map<string, number>();
const tagWritesInFlight = new Set<string>();

function applyPendingBotWrite(thread: EnvironmentThreadShell, force: boolean): void {
  const threadKey = sidebarBotsThreadKey(thread);
  const assignment = readLocalSidebarBotsState().pending[threadKey];
  if (assignment === undefined || tagWritesInFlight.has(threadKey)) return;
  const presentation = readPresentations().get(thread.environmentId);
  if (
    presentation?.connection.phase !== "connected" ||
    !readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)
  ) {
    return;
  }
  const now = Date.now();
  if (
    !force &&
    now - (tagWriteAttemptedAt.get(threadKey) ?? Number.NEGATIVE_INFINITY) < RETRY_AFTER_MS
  ) {
    return;
  }
  const changes = planBotTagChanges(thread.source?.tags, assignment.isBot);
  if (changes.length === 0) return;
  tagWriteAttemptedAt.set(threadKey, now);
  tagWritesInFlight.add(threadKey);
  void (async () => {
    try {
      for (const change of changes) {
        const result = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.setTag,
          {
            environmentId: thread.environmentId,
            input: { threadId: thread.id, tag: change.tag, tagged: change.tagged },
          },
          { reportFailure: false },
        );
        if (result._tag !== "Success") return;
      }
      updateLocalSidebarBotsState((current) => {
        const latest = current.pending[threadKey];
        if (latest?.at !== assignment.at || latest.isBot !== assignment.isBot) return current;
        const { [threadKey]: _landed, ...pending } = current.pending;
        return { ...current, pending };
      });
    } finally {
      tagWritesInFlight.delete(threadKey);
    }
  })();
}

/** Auto-migrates a legacy `group:bots` thread to the first-class `bot` tag when connected. */
function migrateLegacyBotThread(thread: EnvironmentThreadShell): void {
  const threadKey = sidebarBotsThreadKey(thread);
  if (tagWritesInFlight.has(threadKey)) return;
  const presentation = readPresentations().get(thread.environmentId);
  if (
    presentation?.connection.phase !== "connected" ||
    !readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)
  ) {
    return;
  }
  const now = Date.now();
  if (now - (tagWriteAttemptedAt.get(threadKey) ?? Number.NEGATIVE_INFINITY) < RETRY_AFTER_MS) {
    return;
  }
  const changes = planBotTagChanges(thread.source?.tags, true);
  if (changes.length === 0) return;
  tagWriteAttemptedAt.set(threadKey, now);
  tagWritesInFlight.add(threadKey);
  void (async () => {
    try {
      for (const change of changes) {
        const result = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.setTag,
          {
            environmentId: thread.environmentId,
            input: { threadId: thread.id, tag: change.tag, tagged: change.tagged },
          },
          { reportFailure: false },
        );
        if (result._tag !== "Success") return;
      }
    } finally {
      tagWritesInFlight.delete(threadKey);
    }
  })();
}

export function toggleSidebarBotsCollapsed(): void {
  updateLocalSidebarBotsState((current) => setLocalBotsCollapsed(current, !current.collapsed));
}

export function setSidebarThreadsBot(threadKeys: readonly string[], isBot: boolean): void {
  if (threadKeys.length === 0) return;
  const at = new Date().toISOString();
  updateLocalSidebarBotsState((current) =>
    setPendingBotAssignments(current, threadKeys, isBot, at),
  );
  const wanted = new Set(threadKeys);
  for (const thread of readThreads()) {
    if (wanted.has(sidebarBotsThreadKey(thread))) applyPendingBotWrite(thread, true);
  }
}

export function setSidebarThreadBot(threadKey: string, isBot: boolean): void {
  setSidebarThreadsBot([threadKey], isBot);
}

/** Undefined while bots are off in Settings, so menus offer nothing about them. */
export function readIsBotThreadKey(threadKey: string): boolean | undefined {
  if (!getClientSettings().botsEnabled) return undefined;
  return botKeysOf(readLocalSidebarBotsState(), readThreads()).has(threadKey);
}

registerSidebarBotsActions({
  isBot: readIsBotThreadKey,
  setThreadBot: setSidebarThreadBot,
});

const NO_LOCAL_ORDER: LocalBotOrder = {};

const localBotOrderAtom = Atom.writable(
  (get): LocalBotOrder => {
    if (typeof window !== "undefined") {
      get.addFinalizer(subscribeLocal(() => get.refreshSelf()));
    }
    return readLocalSidebarBotsState().order ?? NO_LOCAL_ORDER;
  },
  (ctx, order: LocalBotOrder) => {
    updateLocalSidebarBotsState((current) => setLocalBotOrder(current, order));
    ctx.setSelf(order);
  },
);

const botOrder = createBotOrder({
  registry: appAtomRegistry,
  localAtom: localBotOrderAtom,
  threadsAtom: environmentThreadShells.quietThreadShellsAtom,
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  peopleAtom: multiplayerEnvironment.peopleAtom,
  sharedEnvironmentsAtom,
  invitedEnvironmentsAtom,
  setTag: threadEnvironment.setTag,
  isBot: (thread) =>
    resolveIsBotThread(
      thread.source?.tags,
      readLocalSidebarBotsState().pending[sidebarBotsThreadKey(thread)],
    ),
});

/** Moves a bot within `ordered`, the bots as listed. */
export function moveSidebarBot(
  ordered: ReadonlyArray<EnvironmentThreadShell>,
  threadKey: string,
  destination: ThreadMoveDestination,
): void {
  botOrder.move(ordered, threadKey, destination);
}

export const useBotOrderKeyOf = () => useAtomValue(botOrder.orderKeyOfAtom);

function runSidebarBotsSync(
  local: LocalSidebarBotsState,
  presentations: Presentations,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): void {
  if (presentations.size === 0) return;
  const tagsByThreadKey = new Map(
    threads
      .map((thread) => [sidebarBotsThreadKey(thread), thread.source?.tags] as const)
      .filter(([threadKey]) => !tagWritesInFlight.has(threadKey)),
  );
  const pending = prunePendingBotAssignments({
    pending: local.pending,
    tagsByThreadKey,
    nowMs: Date.now(),
    maxAgeMs: PENDING_BOT_ASSIGNMENT_MAX_AGE_MS,
  });
  if (pending !== local.pending) {
    updateLocalSidebarBotsState((current) =>
      current.pending === local.pending ? { ...current, pending } : current,
    );
    return;
  }
  for (const thread of threads) {
    const threadKey = sidebarBotsThreadKey(thread);
    if (pending[threadKey] !== undefined) {
      applyPendingBotWrite(thread, false);
    } else if (hasLegacyBotsGroupTag(thread.source?.tags)) {
      migrateLegacyBotThread(thread);
    }
  }
}

function useLocalSidebarBotsState(): LocalSidebarBotsState {
  return useSyncExternalStore(
    subscribeLocal,
    readLocalSidebarBotsState,
    () => EMPTY_LOCAL_SIDEBAR_BOTS_STATE,
  );
}

/** Mounted once in the root route; sends pending bot writes and migrates legacy `group:bots`. */
export function SidebarBotsSyncHost() {
  const local = useLocalSidebarBotsState();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const threads = useQuietThreadShells();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flushes pending bot tag writes and migrates legacy group:bots as environments connect
  useEffect(() => {
    runSidebarBotsSync(local, presentations, threads);
  }, [local, presentations, threads]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends the bots' order as environments connect
  useEffect(() => botOrder.start(), []);
  return null;
}

const NO_BOT_KEYS: ReadonlySet<string> = new Set();

/** Off in Settings, no thread counts as a bot here, which leaves them all to T3's own list. */
export function useSidebarBots() {
  const enabled = useClientSettings((settings) => settings.botsEnabled);
  const local = useLocalSidebarBotsState();
  const threads = useQuietThreadShells();
  const botThreadKeys = enabled ? botKeysOf(local, threads) : NO_BOT_KEYS;
  return {
    enabled,
    collapsed: local.collapsed,
    botThreadKeys,
    toggleCollapsed: toggleSidebarBotsCollapsed,
    setThreadBot: setSidebarThreadBot,
    setThreadsBot: setSidebarThreadsBot,
  };
}
