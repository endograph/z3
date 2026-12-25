/**
 * Client-side warm cache (memory + MobileDatabase SQLite) and two-phase RPC bridge for
 * server-generated thread status summaries shown in Z3's Running / Bots modals.
 */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { registerEnvironmentCache } from "../lib/environmentCacheHooks";
import { scopedThreadKey } from "../lib/scopedEntities";
import type * as MobileDatabase from "../persistence/mobile-database";
import { appAtomRegistry } from "./atom-registry";
import {
  extractInstantThreadPreview,
  mergeLatchedRunningRows,
  threadSummaryStateKey,
} from "./threadStatusSummaryModel";

export { extractInstantThreadPreview, mergeLatchedRunningRows, threadSummaryStateKey };

const CACHE_KIND = "thread-status-summary";
const CACHE_SCHEMA_VERSION = 1;
const MAX_STORED_ENTRIES = 120;
const MAX_THREADS_PER_BATCH = 14;
const CACHE_ONLY_CONCURRENCY = 6;
const LLM_CONCURRENCY = 3;
const RUNNING_REFRESH_INTERVAL_MS = 20_000;
const ERROR_RETRY_COOLDOWN_MS = 30_000;

const threadSummarizeStatusCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:thread:summarize-status",
  tag: WS_METHODS.threadSummarizeStatus,
});

export interface ThreadStatusSummaryEntry {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly recentSummary: string | null;
  readonly currentActivity: string | null;
  readonly finalResponseSummary: string | null;
  readonly completedResponseKey: string | null;
  readonly stateKey: string;
  readonly loading: boolean;
  readonly failedAtMs: number | null;
  readonly updatedAtMs: number | null;
}

const StoredSummarySchema = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  recentSummary: Schema.NullOr(Schema.String),
  finalResponseSummary: Schema.NullOr(Schema.String),
  completedResponseKey: Schema.NullOr(Schema.String),
  stateKey: Schema.String,
  updatedAtMs: Schema.NullOr(Schema.Number),
});

const decodeStoredSummary = Schema.decodeUnknownOption(StoredSummarySchema);

type Database = MobileDatabase.MobileDatabase["Service"];

let database: Database | undefined;
let hydration: Promise<void> | undefined;
let generation = 0;

const entries = new Map<string, ThreadStatusSummaryEntry>();
const listeners = new Set<() => void>();
let snapshot: ReadonlyMap<string, ThreadStatusSummaryEntry> = new Map();

function emit(): void {
  snapshot = new Map(entries);
  for (const listener of listeners) listener();
}

function runDb<E>(use: (db: Database) => Effect.Effect<void, E>): void {
  if (database) {
    Effect.runPromise(use(database)).catch(() => {});
  }
}

function trimEntries(): void {
  while (entries.size > MAX_STORED_ENTRIES) {
    const oldest = entries.entries().next().value;
    if (!oldest) break;
    const [key, entry] = oldest;
    entries.delete(key);
    runDb((db) => db.removeCache(entry.environmentId, CACHE_KIND, entry.threadId));
  }
}

function persistEntry(entry: ThreadStatusSummaryEntry): void {
  if (entry.recentSummary === null && entry.finalResponseSummary === null) return;
  const payload = JSON.stringify({
    environmentId: entry.environmentId,
    threadId: entry.threadId,
    recentSummary: entry.recentSummary,
    finalResponseSummary: entry.finalResponseSummary,
    completedResponseKey: entry.completedResponseKey,
    stateKey: entry.stateKey,
    updatedAtMs: entry.updatedAtMs,
  });
  runDb((db) =>
    db.saveCache(entry.environmentId, CACHE_KIND, entry.threadId, CACHE_SCHEMA_VERSION, payload),
  );
}

function setEntry(key: string, entry: ThreadStatusSummaryEntry, persist: boolean): void {
  // Re-insert so Map iteration order tracks recency for oldest-first trimming.
  entries.delete(key);
  entries.set(key, entry);
  trimEntries();
  if (persist) persistEntry(entry);
  emit();
}

function hydrate(): void {
  const db = database;
  if (!db || hydration) return;
  const start = generation;
  hydration = Effect.runPromise(db.listCache(CACHE_KIND)).then(
    (payloads) => {
      if (start !== generation) return;
      let changed = false;
      for (const payload of payloads) {
        try {
          const decoded = decodeStoredSummary(JSON.parse(payload));
          if (Option.isNone(decoded)) continue;
          const rec = decoded.value;
          const key = scopedThreadKey(rec.environmentId, rec.threadId);
          if (entries.has(key)) continue;
          entries.set(key, {
            environmentId: rec.environmentId,
            threadId: rec.threadId,
            recentSummary: rec.recentSummary,
            currentActivity: null,
            finalResponseSummary: rec.finalResponseSummary,
            completedResponseKey: rec.completedResponseKey,
            stateKey: rec.stateKey,
            loading: false,
            failedAtMs: null,
            updatedAtMs: rec.updatedAtMs,
          });
          changed = true;
        } catch {
          // Ignore corrupt cache rows.
        }
      }
      if (changed) {
        trimEntries();
        emit();
      }
    },
    () => {},
  );
}

/** Called once MobileDatabase opens (`environment-cache-store.ts`) to warm cached summaries. */
export function attachThreadStatusSummaryDatabase(service: Database): void {
  database = service;
  hydrate();
}

/** Clears cached thread status summaries in memory for one environment (or all). */
export function clearThreadStatusSummaryCache(environmentId?: EnvironmentId): void {
  generation += 1;
  hydration = undefined;
  let changed = false;
  if (environmentId === undefined) {
    if (entries.size > 0) {
      entries.clear();
      changed = true;
    }
  } else {
    for (const [key, entry] of entries) {
      if (entry.environmentId === environmentId) {
        entries.delete(key);
        changed = true;
      }
    }
  }
  if (changed) emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ReadonlyMap<string, ThreadStatusSummaryEntry> {
  return snapshot;
}

export function useThreadStatusSummaries(): ReadonlyMap<string, ThreadStatusSummaryEntry> {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function shouldFetchSummary(
  thread: EnvironmentThreadShell,
  stateKey: string,
  force: boolean,
  nowMs: number,
): boolean {
  const key = scopedThreadKey(thread.environmentId, thread.id);
  const existing = entries.get(key);
  if (existing?.loading) return false;
  if (force) return true;
  const working = isThreadWorking(thread);
  if (existing === undefined) return true;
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
 *   1. Fast `cacheOnly: true` pass pulls live `currentActivity` + server-cached summaries.
 *   2. Background LLM pass runs only where `needsGeneration` is true (or `force`).
 */
export function requestThreadStatusSummaries(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options?: { readonly force?: boolean },
): void {
  const force = options?.force === true;
  const nowMs = Date.now();
  const batch: Array<{
    readonly thread: EnvironmentThreadShell;
    readonly key: string;
    readonly stateKey: string;
  }> = [];

  for (const thread of threads.slice(0, MAX_THREADS_PER_BATCH)) {
    const key = scopedThreadKey(thread.environmentId, thread.id);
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
            setEntry(
              item.key,
              {
                environmentId: item.thread.environmentId,
                threadId: item.thread.id,
                recentSummary: val.recentSummary ?? (val.summary || null),
                currentActivity: val.currentActivity,
                finalResponseSummary: val.finalResponseSummary,
                completedResponseKey: val.completedResponseKey,
                stateKey: item.stateKey,
                loading: false,
                failedAtMs: null,
                updatedAtMs: finishedAtMs,
              },
              true,
            );
          } else {
            const prev = entries.get(item.key);
            setEntry(
              item.key,
              {
                environmentId: item.thread.environmentId,
                threadId: item.thread.id,
                recentSummary: prev?.recentSummary ?? null,
                currentActivity: prev?.currentActivity ?? null,
                finalResponseSummary: prev?.finalResponseSummary ?? null,
                completedResponseKey: prev?.completedResponseKey ?? null,
                stateKey: item.stateKey,
                loading: false,
                failedAtMs: finishedAtMs,
                updatedAtMs: prev?.updatedAtMs ?? null,
              },
              false,
            );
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
      entries.delete(item.key);
      entries.set(item.key, {
        environmentId: item.thread.environmentId,
        threadId: item.thread.id,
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
    emit();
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
        setEntry(
          item.key,
          {
            environmentId: item.thread.environmentId,
            threadId: item.thread.id,
            recentSummary: val.recentSummary ?? prev?.recentSummary ?? null,
            currentActivity: val.currentActivity,
            finalResponseSummary: val.finalResponseSummary,
            completedResponseKey: val.completedResponseKey,
            stateKey: item.stateKey,
            loading: needsLlm,
            failedAtMs: null,
            updatedAtMs: needsLlm ? (prev?.updatedAtMs ?? null) : now,
          },
          !needsLlm,
        );
        if (needsLlm) {
          llmQueue.push(item);
        } else {
          activeLlmKeys.delete(item.key);
        }
      } else {
        const prev = entries.get(item.key);
        setEntry(
          item.key,
          {
            environmentId: item.thread.environmentId,
            threadId: item.thread.id,
            recentSummary: prev?.recentSummary ?? null,
            currentActivity: prev?.currentActivity ?? null,
            finalResponseSummary: prev?.finalResponseSummary ?? null,
            completedResponseKey: prev?.completedResponseKey ?? null,
            stateKey: item.stateKey,
            loading: false,
            failedAtMs: now,
            updatedAtMs: prev?.updatedAtMs ?? null,
          },
          false,
        );
        activeLlmKeys.delete(item.key);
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
 * Lightweight zero-LLM poll for actively working threads while a modal is open, keeping the
 * 1-line `currentActivity` strip (e.g. `Running bun test`) fresh in real time.
 */
export function refreshLiveWorkingActivities(threads: ReadonlyArray<EnvironmentThreadShell>): void {
  for (const thread of threads.slice(0, MAX_THREADS_PER_BATCH)) {
    if (!isThreadWorking(thread)) continue;
    const key = scopedThreadKey(thread.environmentId, thread.id);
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
        setEntry(
          key,
          {
            environmentId: thread.environmentId,
            threadId: thread.id,
            recentSummary: val.recentSummary ?? prev?.recentSummary ?? null,
            currentActivity: val.currentActivity,
            finalResponseSummary: prev?.finalResponseSummary ?? null,
            completedResponseKey: prev?.completedResponseKey ?? null,
            stateKey: threadSummaryStateKey(thread),
            loading: prev?.loading ?? false,
            failedAtMs: prev?.failedAtMs ?? null,
            updatedAtMs: prev?.updatedAtMs ?? null,
          },
          false,
        );
      } finally {
        activeLiveKeys.delete(key);
      }
    })();
  }
}

registerEnvironmentCache({
  attach: attachThreadStatusSummaryDatabase,
  clear: clearThreadStatusSummaryCache,
});
