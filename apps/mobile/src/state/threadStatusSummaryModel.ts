/**
 * Pure helpers for mobile thread status summaries and latched Running modal lists.
 * Kept runtime-free so unit tests run directly without native or Effect runtime wiring.
 */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { scopedThreadKey } from "../lib/scopedEntities";

const MAX_FALLBACK_CHARS = 160;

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

/**
 * Keeps latched running threads in stable order while the modal is open (even after they finish),
 * appending any newly started running threads below so rows never jump or vanish mid-read.
 */
export function mergeLatchedRunningRows(input: {
  readonly open: boolean;
  readonly latchedRunningKeys: ReadonlyArray<string>;
  readonly runningThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly allThreadsByKey: ReadonlyMap<string, EnvironmentThreadShell>;
}): ReadonlyArray<EnvironmentThreadShell> {
  if (!input.open || input.latchedRunningKeys.length === 0) {
    return input.runningThreads;
  }
  const rows: EnvironmentThreadShell[] = [];
  const seen = new Set<string>();
  for (const key of input.latchedRunningKeys) {
    const live = input.allThreadsByKey.get(key);
    if (live) {
      rows.push(live);
      seen.add(key);
    }
  }
  for (const thread of input.runningThreads) {
    const key = scopedThreadKey(thread.environmentId, thread.id);
    if (!seen.has(key)) {
      rows.push(thread);
      seen.add(key);
    }
  }
  return rows;
}
