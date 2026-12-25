/**
 * Client-side warm cache (memory + localStorage) and two-phase RPC bridge for server-generated
 * thread status summaries shown in the top-anchored desktop Active / Bots modal.
 */
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

const STORAGE_KEY = "foxnet:thread-status-summaries:v1";
const MAX_STORED_ENTRIES = 120;
const MAX_THREADS_PER_BATCH = 14;
const CACHE_ONLY_CONCURRENCY = 6;
const LLM_CONCURRENCY = 3;
const RUNNING_REFRESH_INTERVAL_MS = 20_000;
const ERROR_RETRY_COOLDOWN_MS = 30_000;
const MAX_FALLBACK_CHARS = 160;

const threadSummarizeStatusCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:thread:summarize-status",
  tag: WS_METHODS.threadSummarizeStatus,
});

export interface ThreadStatusSummaryEntry {
  readonly recentSummary: string | null;
  readonly currentActivity: string | null;
  readonly finalResponseSummary: string | null;
  readonly completedResponseKey: string | null;
  readonly stateKey: string;
  readonly loading: boolean;
  readonly failedAtMs: number | null;
  readonly updatedAtMs: number | null;
}

interface StoredSummaryRecord {
  readonly recentSummary: string | null;
  readonly finalResponseSummary: string | null;
  readonly completedResponseKey: string | null;
  readonly stateKey: string;
  readonly updatedAtMs: number | null;
}

const entries = new Map<string, ThreadStatusSummaryEntry>();
const listeners = new Set<() => void>();
let snapshot: ReadonlyMap<string, ThreadStatusSummaryEntry> = new Map();
let hydratedFromStorage = false;

function hydrateFromStorage(): void {
  if (hydratedFromStorage || typeof window === "undefined") return;
  hydratedFromStorage = true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const rec = value as Partial<StoredSummaryRecord>;
      entries.set(key, {
        recentSummary: typeof rec.recentSummary === "string" ? rec.recentSummary : null,
        currentActivity: null,
        finalResponseSummary:
          typeof rec.finalResponseSummary === "string" ? rec.finalResponseSummary : null,
        completedResponseKey:
          typeof rec.completedResponseKey === "string" ? rec.completedResponseKey : null,
        stateKey: typeof rec.stateKey === "string" ? rec.stateKey : "",
        loading: false,
        failedAtMs: null,
        updatedAtMs: typeof rec.updatedAtMs === "number" ? rec.updatedAtMs : null,
      });
    }
    snapshot = new Map(entries);
  } catch {
    // Ignore corrupt localStorage entries.
  }
}

function persistToStorage(): void {
  if (typeof window === "undefined") return;
  try {
    const recent = [...entries.entries()]
      .filter(([, value]) => value.recentSummary !== null || value.finalResponseSummary !== null)
      .slice(-MAX_STORED_ENTRIES);
    const out: Record<string, StoredSummaryRecord> = {};
    for (const [key, value] of recent) {
      out[key] = {
        recentSummary: value.recentSummary,
        finalResponseSummary: value.finalResponseSummary,
        completedResponseKey: value.completedResponseKey,
        stateKey: value.stateKey,
        updatedAtMs: value.updatedAtMs,
      };
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(out));
  } catch {
    // Ignore storage quota errors.
  }
}

function emit(persist = false) {
  snapshot = new Map(entries);
  if (persist) persistToStorage();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  hydrateFromStorage();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ReadonlyMap<string, ThreadStatusSummaryEntry> {
  hydrateFromStorage();
  return snapshot;
}

export function useThreadStatusSummaries(): ReadonlyMap<string, ThreadStatusSummaryEntry> {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Deterministic client-side key capturing visible thread progress for summary caching. */
export function threadSummaryStateKey(thread: EnvironmentThreadShell): string {
  const latestMessage = thread.source.latestVisibleMessage;
  return [
    "v2",
    thread.runtime?.status ?? "idle",
    thread.source.latestRunId ?? "none",
    thread.latestRun?.status ?? "none",
    thread.latestRun?.completedAt ?? "none",
    latestMessage?.id ?? "none",
    latestMessage ? String(latestMessage.updatedAt) : "none",
    String(latestMessage?.text.length ?? 0),
    String(thread.itemCount),
    thread.hasPendingApprovals ? "1" : "0",
    thread.hasPendingUserInput ? "1" : "0",
    String(thread.pendingGuestMessageCount ?? 0),
    String(thread.runningSubagentCount ?? 0),
    thread.goal ? `${thread.goal.status}:${thread.goal.objective}` : "none",
  ].join("|");
}

function cleanMarkdownSnippet(raw: string): string {
  return raw
    .replace(/<t3_code_instructions>[\s\S]*?<\/t3_code_instructions>/giu, " ")
    .replace(/<runtime_info>[\s\S]*?<\/runtime_info>/giu, " ")
    .replace(/<\/?user_request>/giu, " ")
    .replace(/```[\s\S]*?```/gu, " [code] ")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/^[#>*\-\s]+/gmu, "")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Instant zero-latency fallback preview extracted directly from the thread shell. */
export function extractInstantThreadPreview(thread: EnvironmentThreadShell): string | null {
  if (thread.goal?.status === "active" && thread.goal.objective.trim().length > 0) {
    const cleanGoal = cleanMarkdownSnippet(thread.goal.objective);
    if (cleanGoal.length > 0) {
      return cleanGoal.length <= MAX_FALLBACK_CHARS
        ? cleanGoal
        : `${cleanGoal.slice(0, MAX_FALLBACK_CHARS - 1).trimEnd()}…`;
    }
  }
  if (thread.runtime?.status === "failed" && thread.runtime.lastError?.trim()) {
    const cleanErr = cleanMarkdownSnippet(thread.runtime.lastError);
    if (cleanErr.length > 0) {
      return cleanErr.length <= MAX_FALLBACK_CHARS
        ? cleanErr
        : `${cleanErr.slice(0, MAX_FALLBACK_CHARS - 1).trimEnd()}…`;
    }
  }
  const latest = thread.source.latestVisibleMessage;
  if (!latest) return null;
  const cleaned = cleanMarkdownSnippet(latest.text);
  if (!cleaned) return null;
  const prefixed = latest.role === "user" ? `You: ${cleaned}` : cleaned;
  if (prefixed.length <= MAX_FALLBACK_CHARS) return prefixed;
  return `${prefixed.slice(0, MAX_FALLBACK_CHARS - 1).trimEnd()}…`;
}

function shouldFetchSummary(
  thread: EnvironmentThreadShell,
  stateKey: string,
  force: boolean,
  nowMs: number,
): boolean {
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const existing = entries.get(key);
  if (existing?.loading) return false;
  if (force) return true;
  const working = isThreadWorking(thread);
  if (existing === undefined) return true;
  // Working threads always benefit from a fast cacheOnly live-activity check if missing one.
  if (working && existing.currentActivity === null) return true;
  if (existing.failedAtMs !== null && nowMs - existing.failedAtMs < ERROR_RETRY_COOLDOWN_MS) {
    return false;
  }
  if (existing.recentSummary === null) return true;
  if (!working && existing.finalResponseSummary === null && thread.source.latestVisibleMessage) {
    return true;
  }
  if (existing.stateKey !== stateKey) return true;
  if (
    working &&
    existing.updatedAtMs !== null &&
    nowMs - existing.updatedAtMs >= RUNNING_REFRESH_INTERVAL_MS
  ) {
    return true;
  }
  return false;
}

const activeLlmKeys = new Set<string>();
const activeLiveKeys = new Set<string>();

/**
 * Two-phase summary fetch for visible modal rows:
 *   1. Fast `cacheOnly: true` pass pulls live `currentActivity` + server-cached summaries (~5ms).
 *   2. Background LLM pass runs only for threads where `needsGeneration` is true (or `force`).
 */
export function requestThreadStatusSummaries(
  threads: readonly EnvironmentThreadShell[],
  options?: { readonly force?: boolean },
): void {
  hydrateFromStorage();
  const force = options?.force === true;
  const nowMs = Date.now();
  const batch: Array<{
    readonly thread: EnvironmentThreadShell;
    readonly key: string;
    readonly stateKey: string;
  }> = [];

  for (const thread of threads.slice(0, MAX_THREADS_PER_BATCH)) {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (activeLlmKeys.has(key)) continue;
    const stateKey = threadSummaryStateKey(thread);
    if (!shouldFetchSummary(thread, stateKey, force, nowMs)) continue;
    batch.push({ thread, key, stateKey });
  }

  if (batch.length === 0) return;

  const llmQueue: typeof batch = [];

  const runLlmQueue = () => {
    if (llmQueue.length === 0) return;
    let cursor = 0;
    const worker = async () => {
      while (cursor < llmQueue.length) {
        const item = llmQueue[cursor];
        cursor += 1;
        if (!item) break;
        try {
          const result = await runAtomCommand(
            appAtomRegistry,
            threadSummarizeStatusCommand,
            {
              environmentId: item.thread.environmentId,
              input: {
                threadId: item.thread.id,
                ...(force ? { force: true } : {}),
              },
            },
            { reportFailure: false },
          );
          const finishedAtMs = Date.now();
          if (result._tag === "Success") {
            const val = result.value;
            entries.set(item.key, {
              recentSummary: val.recentSummary ?? (val.summary || null),
              currentActivity: val.currentActivity,
              finalResponseSummary: val.finalResponseSummary,
              completedResponseKey: val.completedResponseKey,
              stateKey: item.stateKey,
              loading: false,
              failedAtMs: null,
              updatedAtMs: finishedAtMs,
            });
            emit(true);
          } else {
            const prev = entries.get(item.key);
            entries.set(item.key, {
              recentSummary: prev?.recentSummary ?? null,
              currentActivity: prev?.currentActivity ?? null,
              finalResponseSummary: prev?.finalResponseSummary ?? null,
              completedResponseKey: prev?.completedResponseKey ?? null,
              stateKey: item.stateKey,
              loading: false,
              failedAtMs: finishedAtMs,
              updatedAtMs: prev?.updatedAtMs ?? null,
            });
            emit(false);
          }
        } finally {
          activeLlmKeys.delete(item.key);
        }
      }
    };
    const count = Math.min(LLM_CONCURRENCY, llmQueue.length);
    for (let i = 0; i < count; i += 1) {
      void worker();
    }
  };

  if (force) {
    for (const item of batch) {
      activeLlmKeys.add(item.key);
      const prev = entries.get(item.key);
      entries.set(item.key, {
        recentSummary: prev?.recentSummary ?? null,
        currentActivity: prev?.currentActivity ?? null,
        finalResponseSummary: prev?.finalResponseSummary ?? null,
        completedResponseKey: prev?.completedResponseKey ?? null,
        stateKey: item.stateKey,
        loading: true,
        failedAtMs: null,
        updatedAtMs: prev?.updatedAtMs ?? null,
      });
      llmQueue.push(item);
    }
    emit(false);
    runLlmQueue();
    return;
  }

  for (const item of batch) {
    activeLlmKeys.add(item.key);
  }

  let cacheCursor = 0;
  let completedCacheChecks = 0;
  const runCacheWorker = async () => {
    while (cacheCursor < batch.length) {
      const item = batch[cacheCursor];
      cacheCursor += 1;
      if (!item) break;
      const result = await runAtomCommand(
        appAtomRegistry,
        threadSummarizeStatusCommand,
        {
          environmentId: item.thread.environmentId,
          input: { threadId: item.thread.id, cacheOnly: true },
        },
        { reportFailure: false },
      );
      const now = Date.now();
      if (result._tag === "Success") {
        const val = result.value;
        const prev = entries.get(item.key);
        const needsLlm = val.needsGeneration;
        entries.set(item.key, {
          recentSummary: val.recentSummary ?? prev?.recentSummary ?? null,
          currentActivity: val.currentActivity,
          finalResponseSummary: val.finalResponseSummary,
          completedResponseKey: val.completedResponseKey,
          stateKey: item.stateKey,
          loading: needsLlm,
          failedAtMs: null,
          updatedAtMs: needsLlm ? (prev?.updatedAtMs ?? null) : now,
        });
        if (needsLlm) {
          llmQueue.push(item);
        } else {
          activeLlmKeys.delete(item.key);
        }
        emit(!needsLlm);
      } else {
        // Older server without cacheOnly support or transient error: fall back silently.
        const prev = entries.get(item.key);
        entries.set(item.key, {
          recentSummary: prev?.recentSummary ?? null,
          currentActivity: prev?.currentActivity ?? null,
          finalResponseSummary: prev?.finalResponseSummary ?? null,
          completedResponseKey: prev?.completedResponseKey ?? null,
          stateKey: item.stateKey,
          loading: false,
          failedAtMs: now,
          updatedAtMs: prev?.updatedAtMs ?? null,
        });
        activeLlmKeys.delete(item.key);
        emit(false);
      }

      completedCacheChecks += 1;
      if (completedCacheChecks === batch.length) {
        runLlmQueue();
      }
    }
  };

  const cacheWorkers = Math.min(CACHE_ONLY_CONCURRENCY, batch.length);
  for (let i = 0; i < cacheWorkers; i += 1) {
    void runCacheWorker();
  }
}

/**
 * Lightweight zero-LLM poll for actively working threads while the modal is open, keeping the
 * 1-line `currentActivity` strip (e.g. `Running bun test`) fresh in real time.
 */
export function refreshLiveWorkingActivities(threads: readonly EnvironmentThreadShell[]): void {
  hydrateFromStorage();
  for (const thread of threads.slice(0, MAX_THREADS_PER_BATCH)) {
    if (!isThreadWorking(thread)) continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (activeLiveKeys.has(key) || activeLlmKeys.has(key)) continue;
    activeLiveKeys.add(key);
    void (async () => {
      try {
        const result = await runAtomCommand(
          appAtomRegistry,
          threadSummarizeStatusCommand,
          {
            environmentId: thread.environmentId,
            input: { threadId: thread.id, cacheOnly: true },
          },
          { reportFailure: false },
        );
        if (result._tag !== "Success") return;
        const val = result.value;
        const prev = entries.get(key);
        if (
          prev &&
          prev.currentActivity === val.currentActivity &&
          prev.recentSummary === (val.recentSummary ?? prev.recentSummary)
        ) {
          return;
        }
        entries.set(key, {
          recentSummary: val.recentSummary ?? prev?.recentSummary ?? null,
          currentActivity: val.currentActivity,
          finalResponseSummary: prev?.finalResponseSummary ?? null,
          completedResponseKey: prev?.completedResponseKey ?? null,
          stateKey: threadSummaryStateKey(thread),
          loading: prev?.loading ?? false,
          failedAtMs: prev?.failedAtMs ?? null,
          updatedAtMs: prev?.updatedAtMs ?? null,
        });
        emit(false);
      } finally {
        activeLiveKeys.delete(key);
      }
    })();
  }
}
