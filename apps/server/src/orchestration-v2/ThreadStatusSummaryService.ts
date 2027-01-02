/**
 * Server-side thread status summarizer: recent work summary, live 1-line working activity, and
 * durably cached 1-line completed response summaries (`<stateDir>/thread-status-summaries.json`).
 */
import {
  ThreadSummarizeStatusError,
  type ThreadSummarizeStatusResult,
} from "@t3tools/contracts/botThreads";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveT3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import {
  classifyToolActivity,
  collectToolFilePaths,
  dynamicToolTitle,
  formatReadToolLabel,
  formatSearchToolLabel,
} from "@t3tools/shared/toolActivity";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type * as ProjectService from "../project/ProjectService.ts";
import type * as ServerSettings from "../serverSettings.ts";
import type * as TextGeneration from "../textGeneration/TextGeneration.ts";
import type * as ThreadManagementService from "./ThreadManagementService.ts";

const MAX_RECENT_RUNS = 3;
const MAX_RECENT_MESSAGES = 10;
const MAX_RECENT_TURN_ITEMS = 10;
const MAX_MESSAGE_CHARS = 550;
const MAX_FINAL_RESPONSE_INPUT_CHARS = 2_400;
const MAX_PROMPT_DIGEST_CHARS = 5_800;
const MAX_SUMMARY_CHARS = 72;
const MAX_RESPONSE_SUMMARY_CHARS = 150;
const MAX_ACTIVITY_CHARS = 120;
const MAX_RECENT_CACHE_ENTRIES = 300;
const MAX_RESPONSE_CACHE_ENTRIES = 500;
const RUNNING_SUMMARY_THROTTLE_MS = 15_000;
const RECENT_SUMMARY_PROMPT_VERSION = "v2";
const CACHE_FILENAME = "thread-status-summaries.json";

const RUNNING_RUN_STATUSES = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

export interface ThreadStatusSummaryContextInput {
  readonly thread: Pick<OrchestrationV2AppThread, "id" | "title">;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>;
}

export interface ThreadStatusSummaryContext {
  readonly fingerprint: string;
  readonly recentPrompt: string | null;
  readonly finalResponsePrompt: string | null;
  readonly combinedPrompt: string | null;
  readonly currentActivity: string | null;
  readonly completedResponseKey: string | null;
  readonly isRunning: boolean;
  readonly activeRunId: string | null;
  readonly hasPendingRequest: boolean;
  readonly emptyFallback: string;
}

function stripInjectedPromptBoilerplate(raw: string): string {
  return raw
    .replace(/<t3_code_instructions>[\s\S]*?<\/t3_code_instructions>/giu, " ")
    .replace(/<runtime_info>[\s\S]*?<\/runtime_info>/giu, " ")
    .replace(/<\/?user_request>/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function fileBasename(fileName: string): string {
  const normalized = fileName.replace(/\\/gu, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

const GENERIC_COMMAND_TITLES = new Set([
  "ran command",
  "run command",
  "running command",
  "command",
  "bash",
  "shell",
]);

const SHELL_SETUP_COMMANDS = new Set([
  "cd",
  "set",
  "export",
  "source",
  ".",
  "unset",
  "umask",
  "pushd",
  "popd",
  "true",
  ":",
]);

const SHELL_WRAPPERS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh"]);
const LAUNCH_WRAPPERS = new Set(["sudo", "env", "nohup", "time", "nice", "command", "builtin"]);

function stripOuterQuotes(word: string): string {
  if (
    word.length >= 2 &&
    ((word.startsWith('"') && word.endsWith('"')) || (word.startsWith("'") && word.endsWith("'")))
  ) {
    return word.slice(1, -1);
  }
  return word;
}

function tokenizeSimpleShellSegment(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && ch === "\\" && i + 1 < segment.length) {
        i += 1;
        current += segment[i]!;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "\\" && i + 1 < segment.length) {
      i += 1;
      current += segment[i]!;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function splitTopLevelCommandSegments(raw: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (quote !== null) {
      current += ch;
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "\\" && next !== undefined) {
        i += 1;
        current += next;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\\" && next !== undefined) {
      i += 1;
      current += ch + next;
      continue;
    }
    if (ch === "\n" || ch === ";") {
      if (current.trim().length > 0) segments.push(current.trim());
      current = "";
      continue;
    }
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (current.trim().length > 0) segments.push(current.trim());
      current = "";
      i += 1;
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) segments.push(current.trim());
  return segments;
}

/** Extracts the main executable name from a shell command, matching T3's timeline `Running <program>`. */
export function extractCommandProgramName(raw: string, depth = 0): string | null {
  if (depth > 3) return null;
  const segments = splitTopLevelCommandSegments(raw);
  for (const segment of segments) {
    const trimmed = segment.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const tokens = tokenizeSimpleShellSegment(trimmed);
    let i = 0;
    while (i < tokens.length) {
      const word = tokens[i]!;
      if (word === "!") {
        i += 1;
        continue;
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)) {
        i += 1;
        continue;
      }
      if (/^(?:\d*[<>]+|&>)/u.test(word)) {
        // Standalone redirection token consumes the target path if not attached.
        if (/^(?:\d*[<>]+|&>)$/u.test(word)) i += 2;
        else i += 1;
        continue;
      }
      const base = fileBasename(stripOuterQuotes(word));
      if (base === "timeout") {
        i += 1;
        while (i < tokens.length && tokens[i]!.startsWith("-")) i += 1;
        // Skip duration argument.
        if (i < tokens.length) i += 1;
        continue;
      }
      if (LAUNCH_WRAPPERS.has(base)) {
        i += 1;
        while (i < tokens.length && tokens[i]!.startsWith("-")) {
          const flag = tokens[i]!;
          i += 1;
          if (flag === "--") break;
          if (
            (base === "sudo" && (flag === "-u" || flag === "-g")) ||
            (base === "env" && flag === "-u") ||
            (base === "nice" && flag === "-n")
          ) {
            i += 1;
          }
        }
        continue;
      }
      if (SHELL_WRAPPERS.has(base)) {
        let j = i + 1;
        let scriptPayload: string | null = null;
        while (j < tokens.length) {
          const arg = tokens[j]!;
          if (/^-[A-Za-z]*c$/u.test(arg) && j + 1 < tokens.length) {
            scriptPayload = tokens[j + 1]!;
            break;
          }
          if (!arg.startsWith("-")) break;
          j += 1;
        }
        if (scriptPayload !== null) {
          const unwrapped = extractCommandProgramName(scriptPayload, depth + 1);
          if (unwrapped !== null) return unwrapped;
        }
        return base;
      }
      if (SHELL_SETUP_COMMANDS.has(base)) {
        // Setup segment (e.g. `cd dir && ...` or `set -e`): advance to next segment.
        i = tokens.length;
        break;
      }
      if (!base || base.startsWith("-")) return null;
      return base;
    }
  }
  return null;
}

function formatLiveTurnItemActivity(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "approval_request": {
      const detail = item.prompt?.trim() || item.reason?.trim() || item.title?.trim();
      return truncateText(
        detail ? `Needs approval: ${detail}` : "Approval requested",
        MAX_ACTIVITY_CHARS,
      );
    }
    case "user_input_request": {
      const firstQuestion = item.questions[0]?.question?.trim() || item.title?.trim();
      return truncateText(firstQuestion || "Input requested", MAX_ACTIVITY_CHARS);
    }
    case "command_execution": {
      const rawInput = item.input.trim();
      if (rawInput.length > 0) {
        const program = extractCommandProgramName(rawInput);
        return truncateText(program ? `Running ${program}` : "Running command", MAX_ACTIVITY_CHARS);
      }
      const title = item.title?.trim() ?? "";
      if (title.length > 0 && !GENERIC_COMMAND_TITLES.has(title.toLowerCase())) {
        return truncateText(title, MAX_ACTIVITY_CHARS);
      }
      return "Running command";
    }
    case "file_change": {
      if (item.changes !== undefined && item.changes.length > 1) {
        return truncateText(`Editing ${item.changes.length} files`, MAX_ACTIVITY_CHARS);
      }
      return truncateText(`Editing ${fileBasename(item.fileName)}`, MAX_ACTIVITY_CHARS);
    }
    case "file_search": {
      const label =
        item.title?.trim() ||
        formatSearchToolLabel(item as unknown as Record<string, unknown>) ||
        (item.pattern ? `Searched ${item.pattern}` : "Searching files");
      return truncateText(label, MAX_ACTIVITY_CHARS);
    }
    case "web_search": {
      const label =
        item.title?.trim() ||
        (item.patterns?.length ? `Searched ${item.patterns.join(", ")}` : "Searching the web");
      return truncateText(label, MAX_ACTIVITY_CHARS);
    }
    case "subagent": {
      const detail = item.progress?.trim() || item.title?.trim() || item.prompt.trim();
      return truncateText(detail || "Subagent", MAX_ACTIVITY_CHARS);
    }
    case "dynamic_tool": {
      const mcpDef =
        resolveT3McpToolDefinition(item.toolName, item.input) ??
        resolveT3McpToolDefinition(item.title, item.input);
      if (mcpDef !== null) {
        return truncateText(`${mcpDef.labels[1]} ${mcpDef.labels[3]}`, MAX_ACTIVITY_CHARS);
      }
      const classified = classifyToolActivity({
        itemType: "dynamic_tool_call",
        data: { toolName: item.toolName ?? undefined, input: item.input },
      });
      if (classified === "read") {
        const paths = collectToolFilePaths({ input: item.input });
        return truncateText(
          paths[0] ? formatReadToolLabel(paths[0], Math.max(0, paths.length - 1)) : "Read file",
          MAX_ACTIVITY_CHARS,
        );
      }
      if (classified === "search") {
        const label =
          formatSearchToolLabel({ input: item.input }) ??
          item.title?.trim() ??
          item.toolName?.trim() ??
          "Searched files";
        return truncateText(label, MAX_ACTIVITY_CHARS);
      }
      const label =
        dynamicToolTitle(item.toolName, item.input, item.title) ??
        item.title?.trim() ??
        item.toolName?.trim() ??
        "Tool call";
      return truncateText(label, MAX_ACTIVITY_CHARS);
    }
    case "compaction":
      return "Compacting context";
    case "todo_list": {
      const running = item.steps.find((step) => step.status === "running");
      if (running?.text) {
        return truncateText(running.text, MAX_ACTIVITY_CHARS);
      }
      return null;
    }
    case "assistant_message": {
      const cleaned = item.text.replace(/\s+/gu, " ").trim();
      if (!cleaned) return "Writing response…";
      return truncateText(cleaned, MAX_ACTIVITY_CHARS);
    }
    case "reasoning": {
      const cleaned = item.text.replace(/\s+/gu, " ").trim();
      if (!cleaned) return "Thinking";
      return truncateText(cleaned, MAX_ACTIVITY_CHARS);
    }
    default:
      return null;
  }
}

/**
 * Extracts a deterministic, 1-line live status string for an actively running thread (e.g.
 * `Running bun test`, `Editing StatusRailPopover.tsx`, `Waiting for approval: git push`).
 * Returns `null` when the thread is idle / completed.
 */
export function extractCurrentWorkingActivity(input: {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>;
}): string | null {
  const sortedRuns = [...input.runs].sort((a, b) => a.ordinal - b.ordinal);
  const activeRun = sortedRuns.findLast((run) => RUNNING_RUN_STATUSES.has(run.status)) ?? null;
  if (activeRun === null) return null;

  const sortedItems = [...input.turnItems].sort((a, b) => a.ordinal - b.ordinal);
  const activeItems = sortedItems.filter(
    (item) => item.runId === activeRun.id || item.status === "running",
  );

  const pendingReq = input.runtimeRequests.find((request) => request.status === "pending");
  if (pendingReq !== undefined) {
    const matchingItem = activeItems.findLast(
      (item) =>
        (item.type === "approval_request" || item.type === "user_input_request") &&
        item.requestId === pendingReq.id,
    );
    if (matchingItem !== undefined) {
      const formatted = formatLiveTurnItemActivity(matchingItem);
      if (formatted !== null) return formatted;
    }
    if (pendingReq.kind === "user_input") return "Waiting for user input";
    return `Waiting for approval (${pendingReq.kind})`;
  }

  for (let i = activeItems.length - 1; i >= 0; i -= 1) {
    const item = activeItems[i];
    if (!item || item.status !== "running") continue;
    const formatted = formatLiveTurnItemActivity(item);
    if (formatted !== null) return formatted;
  }

  for (let i = activeItems.length - 1; i >= 0; i -= 1) {
    const item = activeItems[i];
    if (!item || item.type === "user_message" || item.type === "checkpoint") continue;
    if (item.type === "assistant_message" && !item.streaming) continue;
    if (item.type === "reasoning" && !item.streaming) continue;
    const formatted = formatLiveTurnItemActivity(item);
    if (formatted !== null) return formatted;
  }

  if (activeRun.status === "preparing") return "Setting up workspace…";
  if (activeRun.status === "queued") return "Queued…";
  if (activeRun.status === "waiting") return "Waiting…";
  return "Working…";
}

function formatTurnItemLine(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "command_execution": {
      const exitSuffix = item.exitCode !== undefined ? ` (exit ${item.exitCode})` : "";
      return `[command ${item.status}${exitSuffix}] ${truncateText(item.input, 160)}`;
    }
    case "file_change": {
      const delta =
        item.additions !== undefined || item.deletions !== undefined
          ? ` (+${item.additions ?? 0}/-${item.deletions ?? 0})`
          : "";
      return `[file ${item.status}] ${item.fileName}${delta}`;
    }
    case "dynamic_tool": {
      const name = item.toolName ?? item.title ?? "tool";
      return `[tool ${item.status}] ${truncateText(name, 100)}`;
    }
    case "subagent": {
      const detail = item.progress
        ? `${truncateText(item.prompt, 90)} | progress: ${truncateText(item.progress, 90)}`
        : truncateText(item.prompt, 140);
      return `[subagent ${item.status}] ${detail}`;
    }
    case "todo_list": {
      const running = item.steps.filter((step) => step.status === "running");
      const completed = item.steps.filter((step) => step.status === "completed").length;
      const current = running[0]?.text ? `, current: ${truncateText(running[0].text, 100)}` : "";
      return `[checklist ${completed}/${item.steps.length} done${current}]`;
    }
    case "approval_request": {
      const detail = item.prompt ?? item.reason ?? item.title ?? item.requestKind;
      return `[approval ${item.status} (${item.requestKind})] ${truncateText(detail, 140)}`;
    }
    case "user_input_request": {
      const firstQuestion = item.questions[0]?.question ?? item.title ?? "Waiting for user input";
      return `[user input ${item.status}] ${truncateText(firstQuestion, 140)}`;
    }
    case "error":
      return `[error] ${truncateText(item.failure.message, 160)}`;
    case "proposed_plan":
      return `[proposed plan ${item.status}] ${truncateText(item.markdown, 140)}`;
    default:
      return null;
  }
}

export function sanitizeStatusSummary(
  raw: string,
  maxChars = MAX_SUMMARY_CHARS,
  options?: { readonly stripTrailingPeriod?: boolean },
): string {
  let cleaned = raw
    .replace(/^```(?:json|text|markdown)?\s*/iu, "")
    .replace(/\s*```$/u, "")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^["'`]+|["'`]+$/gu, "")
    .trim();
  if (options?.stripTrailingPeriod) {
    cleaned = cleaned.replace(/\.+$/u, "").trim();
  }
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 1).trimEnd()}…`;
}

/** Parses `RECENT: ...` and `RESPONSE: ...` from a combined 1-shot text-model reply. */
export function parseCombinedStatusOutput(raw: string): {
  readonly recentSummary: string | null;
  readonly finalResponseSummary: string | null;
} {
  const stripped = raw
    .replace(/^```(?:json|text|markdown)?\s*/iu, "")
    .replace(/\s*```$/u, "")
    .trim();
  const recentMatch = stripped.match(/RECENT:\s*([\s\S]*?)(?=\n\s*RESPONSE:|$)/iu);
  const responseMatch = stripped.match(/RESPONSE:\s*([\s\S]*)$/iu);
  const recentRaw = recentMatch?.[1]?.trim() ?? "";
  const responseRaw = responseMatch?.[1]?.trim() ?? "";
  if (recentRaw.length > 0 || responseRaw.length > 0) {
    return {
      recentSummary:
        recentRaw.length > 0
          ? sanitizeStatusSummary(recentRaw, MAX_SUMMARY_CHARS, { stripTrailingPeriod: true })
          : null,
      finalResponseSummary:
        responseRaw.length > 0
          ? sanitizeStatusSummary(responseRaw, MAX_RESPONSE_SUMMARY_CHARS)
          : null,
    };
  }
  const fallback = sanitizeStatusSummary(stripped, MAX_SUMMARY_CHARS, {
    stripTrailingPeriod: true,
  });
  return {
    recentSummary: fallback || null,
    finalResponseSummary: null,
  };
}

/**
 * Pure digest + fingerprint builder covering:
 * - last 3 runs (or up to last 10 user/assistant messages) + recent live turn activity
 * - deterministic 1-line `currentActivity` for working threads
 * - immutable `completedResponseKey` + latest completed assistant reply for completed threads
 */
export function buildThreadStatusSummaryContext(
  input: ThreadStatusSummaryContextInput,
): ThreadStatusSummaryContext {
  const sortedRuns = [...input.runs].sort((a, b) => a.ordinal - b.ordinal);
  const latestRun = sortedRuns.at(-1) ?? null;
  const recentRuns = sortedRuns.slice(-MAX_RECENT_RUNS);
  const recentRunIds = new Set(recentRuns.map((run) => run.id));
  const activeRun = sortedRuns.findLast((run) => RUNNING_RUN_STATUSES.has(run.status)) ?? null;
  const isRunning = activeRun !== null;
  const currentActivity = extractCurrentWorkingActivity({
    runs: sortedRuns,
    turnItems: input.turnItems,
    runtimeRequests: input.runtimeRequests,
  });

  const conversationalMessages = input.messages.filter(
    (message) => message.role === "user" || message.role === "assistant",
  );
  const byLastRuns = new Set(
    conversationalMessages
      .filter((message) => message.runId !== null && recentRunIds.has(message.runId))
      .map((message) => message.id),
  );
  const lastTenIds = new Set(
    conversationalMessages.slice(-MAX_RECENT_MESSAGES).map((message) => message.id),
  );
  const selectedMessages = conversationalMessages
    .filter((message) => byLastRuns.has(message.id) || lastTenIds.has(message.id))
    .slice(-12);

  const sortedTurnItems = [...input.turnItems].sort((a, b) => a.ordinal - b.ordinal);
  const targetRunId = activeRun?.id ?? latestRun?.id ?? null;
  const activityItems = sortedTurnItems
    .filter((item) => {
      if (
        item.type === "user_message" ||
        item.type === "assistant_message" ||
        item.type === "reasoning" ||
        item.type === "checkpoint" ||
        item.type === "notification"
      ) {
        return false;
      }
      return targetRunId === null || item.runId === targetRunId || item.status === "running";
    })
    .slice(-MAX_RECENT_TURN_ITEMS);

  const pendingRequests = input.runtimeRequests.filter((request) => request.status === "pending");
  const lastMessage = conversationalMessages.at(-1);
  const lastTurnItem = sortedTurnItems.at(-1);

  // Completed response key only applies when the thread is NOT actively working.
  const latestTerminalRun =
    !isRunning && latestRun !== null && TERMINAL_RUN_STATUSES.has(latestRun.status)
      ? latestRun
      : null;
  const latestCompletedAssistantMessage = !isRunning
    ? (conversationalMessages.findLast(
        (message) =>
          message.role === "assistant" &&
          !message.streaming &&
          message.text.trim().length > 0 &&
          (latestTerminalRun === null || message.runId === latestTerminalRun.id),
      ) ??
      conversationalMessages.findLast(
        (message) =>
          message.role === "assistant" && !message.streaming && message.text.trim().length > 0,
      ) ??
      null)
    : null;
  const completedResponseKey =
    !isRunning && latestCompletedAssistantMessage !== null
      ? `${input.thread.id}:${latestTerminalRun?.id ?? latestCompletedAssistantMessage.runId ?? "reply"}:${latestCompletedAssistantMessage.id}`
      : null;

  const fingerprint = [
    RECENT_SUMMARY_PROMPT_VERSION,
    latestRun?.id ?? "none",
    latestRun?.status ?? "idle",
    activeRun?.id ?? "none",
    activeRun?.status ?? "none",
    String(conversationalMessages.length),
    lastMessage
      ? `${lastMessage.id}:${DateTime.formatIso(lastMessage.updatedAt)}:${lastMessage.text.length}`
      : "none",
    lastTurnItem
      ? `${lastTurnItem.id}:${lastTurnItem.type}:${lastTurnItem.status}:${DateTime.formatIso(lastTurnItem.updatedAt)}`
      : "none",
    pendingRequests.map((req) => `${req.id}:${req.kind}`).join(","),
  ].join("|");

  const messageLines: string[] = [];
  for (const message of selectedMessages) {
    const cleaned =
      message.role === "user"
        ? stripInjectedPromptBoilerplate(message.text)
        : message.text.replace(/\s+/gu, " ").trim();
    if (!cleaned) continue;
    const roleLabel = message.role === "user" ? "User" : "Assistant";
    const suffix = message.streaming ? " (streaming)" : "";
    messageLines.push(`${roleLabel}${suffix}: ${truncateText(cleaned, MAX_MESSAGE_CHARS)}`);
  }

  const activityLines = activityItems
    .map(formatTurnItemLine)
    .filter((line): line is string => line !== null);

  if (messageLines.length === 0 && activityLines.length === 0 && pendingRequests.length === 0) {
    return {
      fingerprint,
      recentPrompt: null,
      finalResponsePrompt: null,
      combinedPrompt: null,
      currentActivity,
      completedResponseKey: null,
      isRunning,
      activeRunId: activeRun?.id ?? null,
      hasPendingRequest: false,
      emptyFallback: "New thread, no messages yet.",
    };
  }

  const sections: string[] = [
    `Thread title: ${truncateText(input.thread.title || "Untitled", 120)}`,
    `Run state: ${activeRun ? activeRun.status : (latestRun?.status ?? "idle")}`,
  ];
  if (pendingRequests.length > 0) {
    sections.push(`Pending requests: ${pendingRequests.map((request) => request.kind).join(", ")}`);
  }
  if (activityLines.length > 0) {
    sections.push(`Latest run activity:\n${activityLines.join("\n")}`);
  }
  if (messageLines.length > 0) {
    sections.push(
      `Recent conversation (last ${recentRuns.length || 1} turns / ${messageLines.length} messages):\n${messageLines.join("\n")}`,
    );
  }

  let digest = sections.join("\n\n");
  if (digest.length > MAX_PROMPT_DIGEST_CHARS) {
    digest = `${digest.slice(0, MAX_PROMPT_DIGEST_CHARS - 1).trimEnd()}…`;
  }

  const recentPrompt = [
    "You label the current activity of a software engineering agent thread for a compact overview modal.",
    'Return ONLY a JSON object of the form {"transcription": "<phrase>"} (using the "transcription" key for the label text).',
    'Write ONE ultra-terse plain-text activity phrase of 3 to 7 words (max 60 characters, no trailing period, no markdown, no bullets, no quotes, do not repeat the thread title) naming what this thread is doing or was just working on, e.g. "Investigating a mobile startup failure" or "Doing code review".',
    "",
    digest,
  ].join("\n");

  const finalResponseText =
    latestCompletedAssistantMessage !== null
      ? truncateText(latestCompletedAssistantMessage.text, MAX_FINAL_RESPONSE_INPUT_CHARS)
      : null;

  const finalResponsePrompt =
    finalResponseText !== null
      ? [
          "Summarize this final assistant response in ONE short plain-text sentence (max 125 characters, no markdown, no bullets, no quotes) capturing the concrete outcome, answer, or next question for the user.",
          'Return ONLY a JSON object of the form {"transcription": "<one-line summary>"}.',
          "",
          `Thread title: ${truncateText(input.thread.title || "Untitled", 120)}`,
          `Final response:\n${finalResponseText}`,
        ].join("\n")
      : null;

  const combinedPrompt =
    finalResponseText !== null
      ? [
          "You summarize a completed software engineering agent thread for a compact overview modal.",
          'Return ONLY a JSON object of the form {"transcription": "RECENT: <recent work>\\nRESPONSE: <final reply>"}.',
          '- RECENT: ONE ultra-terse plain-text activity phrase of 3 to 7 words (max 60 chars, no trailing period, no markdown/quotes), e.g. "Investigating a mobile startup failure" or "Doing code review".',
          "- RESPONSE: 1 crisp plain-text sentence (max 125 chars, no markdown/quotes) summarizing the concrete outcome or question from the final assistant response below.",
          "Do not repeat the thread title.",
          "",
          digest,
          "",
          `Final assistant response to summarize for RESPONSE:\n${finalResponseText}`,
        ].join("\n")
      : null;

  return {
    fingerprint,
    recentPrompt,
    finalResponsePrompt,
    combinedPrompt,
    currentActivity,
    completedResponseKey,
    isRunning,
    activeRunId: activeRun?.id ?? null,
    hasPendingRequest: pendingRequests.length > 0,
    emptyFallback: "No recent activity.",
  };
}

const CachedRecentEntrySchema = Schema.Struct({
  summary: Schema.String,
  fingerprint: Schema.String,
  generatedAt: Schema.String,
  generatedAtMs: Schema.Number,
  activeRunId: Schema.NullOr(Schema.String),
  hasPendingRequest: Schema.Boolean,
});
type CachedRecentEntry = typeof CachedRecentEntrySchema.Type;

const CachedResponseEntrySchema = Schema.Struct({
  summary: Schema.String,
  generatedAt: Schema.String,
});
type CachedResponseEntry = typeof CachedResponseEntrySchema.Type;

const PersistedSummaryCacheSchema = Schema.Struct({
  version: Schema.Literal(1),
  recent: Schema.Record(Schema.String, CachedRecentEntrySchema),
  responses: Schema.Record(Schema.String, CachedResponseEntrySchema),
});

const decodePersistedCache = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PersistedSummaryCacheSchema),
);
const encodePersistedCache = Schema.encodeEffect(
  Schema.fromJsonString(PersistedSummaryCacheSchema),
);

export interface ThreadStatusSummarizerDeps {
  readonly threads: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "getThreadRecords"
  >;
  readonly projects: Pick<ProjectService.ProjectService["Service"], "getById">;
  readonly serverSettings: Pick<ServerSettings.ServerSettingsService["Service"], "getSettings">;
  readonly textGeneration: Pick<
    TextGeneration.TextGeneration["Service"],
    "generateTranscriptionPostProcessing"
  >;
  readonly fileSystem: Pick<FileSystem.FileSystem, "exists" | "readFileString" | "writeFileString">;
  readonly path?: Pick<Path.Path, "join"> | undefined;
  readonly stateDir?: string | undefined;
  readonly nowMs?: () => number;
}

export function createThreadStatusSummarizer(deps: ThreadStatusSummarizerDeps) {
  const readNowMs = () =>
    deps.nowMs !== undefined ? Effect.sync(deps.nowMs) : Clock.currentTimeMillis;
  const recentCache = new Map<string, CachedRecentEntry>();
  const responseCache = new Map<string, CachedResponseEntry>();
  const inFlight = new Map<
    string,
    Deferred.Deferred<ThreadSummarizeStatusResult, ThreadSummarizeStatusError>
  >();
  let diskLoaded = false;

  const cacheFilePath =
    deps.stateDir && deps.path ? deps.path.join(deps.stateDir, CACHE_FILENAME) : null;

  const setBounded = <V>(map: Map<string, V>, key: string, value: V, limit: number) => {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    if (map.size > limit) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
  };

  const ensureDiskLoaded = Effect.gen(function* () {
    if (diskLoaded || cacheFilePath === null) {
      diskLoaded = true;
      return;
    }
    diskLoaded = true;
    const raw = yield* deps.fileSystem
      .readFileString(cacheFilePath)
      .pipe(Effect.orElseSucceed(() => null));
    if (raw === null) return;
    const decoded = yield* decodePersistedCache(raw).pipe(Effect.orElseSucceed(() => null));
    if (decoded === null) return;
    for (const [key, entry] of Object.entries(decoded.recent)) {
      if (!recentCache.has(key)) {
        setBounded(recentCache, key, entry, MAX_RECENT_CACHE_ENTRIES);
      }
    }
    for (const [key, entry] of Object.entries(decoded.responses)) {
      if (!responseCache.has(key)) {
        setBounded(responseCache, key, entry, MAX_RESPONSE_CACHE_ENTRIES);
      }
    }
  });

  const persistToDisk = Effect.gen(function* () {
    if (cacheFilePath === null) return;
    const payload = {
      version: 1 as const,
      recent: Object.fromEntries(recentCache.entries()),
      responses: Object.fromEntries(responseCache.entries()),
    };
    const encoded = yield* encodePersistedCache(payload).pipe(Effect.orElseSucceed(() => null));
    if (encoded === null) return;
    yield* deps.fileSystem.writeFileString(cacheFilePath, encoded).pipe(Effect.ignore);
  });

  return Effect.fn("ThreadStatusSummary.summarize")(function* (input: {
    readonly threadId: ThreadId;
    readonly force?: boolean | undefined;
    readonly cacheOnly?: boolean | undefined;
  }): Effect.fn.Return<ThreadSummarizeStatusResult, ThreadSummarizeStatusError> {
    yield* ensureDiskLoaded;

    const records = yield* deps.threads
      .getThreadRecords(input.threadId, ["messages", "runs", "turnItems", "runtimeRequests"])
      .pipe(
        Effect.mapError(
          (cause) =>
            new ThreadSummarizeStatusError({
              message: cause instanceof Error ? cause.message : "Could not load thread records.",
            }),
        ),
      );

    const { captain } = records.thread;
    if (captain != null) {
      // Its chat hides what it writes and does, so its own status line stands in for a summary.
      const summary = captain.status ?? "";
      return {
        summary,
        recentSummary: captain.status ?? null,
        currentActivity: null,
        finalResponseSummary: null,
        completedResponseKey: null,
        needsGeneration: false,
        fingerprint: `captain:${summary}`,
        generatedAt: DateTime.formatIso(DateTime.makeUnsafe(yield* readNowMs())),
      };
    }

    const context = buildThreadStatusSummaryContext({
      thread: records.thread,
      runs: records.runs,
      messages: records.messages,
      turnItems: records.turnItems,
      runtimeRequests: records.runtimeRequests,
    });

    const now = yield* readNowMs();
    const force = input.force === true;
    const cachedRecent = recentCache.get(input.threadId);
    const recentFresh =
      !force &&
      cachedRecent !== undefined &&
      (cachedRecent.fingerprint === context.fingerprint ||
        (context.isRunning &&
          context.activeRunId !== null &&
          cachedRecent.activeRunId === context.activeRunId &&
          !context.hasPendingRequest &&
          !cachedRecent.hasPendingRequest &&
          now - cachedRecent.generatedAtMs < RUNNING_SUMMARY_THROTTLE_MS));

    const responseKey = context.completedResponseKey;
    const cachedResponse =
      responseKey !== null && !context.isRunning ? responseCache.get(responseKey) : undefined;
    const responseFresh =
      responseKey === null || context.isRunning || (!force && cachedResponse !== undefined);

    if (context.recentPrompt === null && context.finalResponsePrompt === null) {
      const generatedAt = DateTime.formatIso(DateTime.makeUnsafe(now));
      setBounded(
        recentCache,
        input.threadId,
        {
          summary: context.emptyFallback,
          fingerprint: context.fingerprint,
          generatedAt,
          generatedAtMs: now,
          activeRunId: context.activeRunId,
          hasPendingRequest: context.hasPendingRequest,
        },
        MAX_RECENT_CACHE_ENTRIES,
      );
      return {
        summary: context.emptyFallback,
        recentSummary: context.emptyFallback,
        currentActivity: context.currentActivity,
        finalResponseSummary: null,
        completedResponseKey: null,
        needsGeneration: false,
        fingerprint: context.fingerprint,
        generatedAt,
      };
    }

    const needRecent = !recentFresh && context.recentPrompt !== null;
    const needResponse =
      !context.isRunning &&
      responseKey !== null &&
      !responseFresh &&
      context.finalResponsePrompt !== null;

    if (!needRecent && !needResponse) {
      const recentSummary = cachedRecent?.summary ?? null;
      const finalResponseSummary = !context.isRunning ? (cachedResponse?.summary ?? null) : null;
      const generatedAt =
        cachedRecent?.generatedAt ??
        cachedResponse?.generatedAt ??
        DateTime.formatIso(DateTime.makeUnsafe(now));
      return {
        summary: recentSummary ?? finalResponseSummary ?? "",
        recentSummary,
        currentActivity: context.currentActivity,
        finalResponseSummary,
        completedResponseKey: responseKey,
        needsGeneration: false,
        fingerprint: context.fingerprint,
        generatedAt,
      };
    }

    if (input.cacheOnly === true) {
      const recentSummary = cachedRecent?.summary ?? null;
      const finalResponseSummary = !context.isRunning ? (cachedResponse?.summary ?? null) : null;
      const generatedAt =
        cachedRecent?.generatedAt ??
        cachedResponse?.generatedAt ??
        DateTime.formatIso(DateTime.makeUnsafe(now));
      return {
        summary: recentSummary ?? finalResponseSummary ?? "",
        recentSummary,
        currentActivity: context.currentActivity,
        finalResponseSummary,
        completedResponseKey: responseKey,
        needsGeneration: true,
        fingerprint: context.fingerprint,
        generatedAt,
      };
    }

    const dedupeKey = `${input.threadId}:${context.fingerprint}:${responseKey ?? "none"}:${force ? "force" : "auto"}`;
    const existingFlight = inFlight.get(dedupeKey);
    if (existingFlight !== undefined) {
      return yield* Deferred.await(existingFlight);
    }

    const deferred = yield* Deferred.make<
      ThreadSummarizeStatusResult,
      ThreadSummarizeStatusError
    >();
    inFlight.set(dedupeKey, deferred);

    const runSummary = Effect.gen(function* () {
      const serverSettings = yield* deps.serverSettings.getSettings.pipe(
        Effect.tapError((cause) =>
          Effect.logDebug("Could not read server text generation settings", { cause }),
        ),
        Effect.mapError(
          () =>
            new ThreadSummarizeStatusError({
              message: "Could not read server text generation settings.",
            }),
        ),
      );
      const projectSettings = resolveProjectSettings(
        serverSettings,
        records.thread.projectId,
      ).settings;

      const project = yield* deps.projects
        .getById(records.thread.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const worktreePath = records.thread.worktreePath;
      const worktreeExists =
        worktreePath !== null &&
        (yield* deps.fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
      const cwd = worktreeExists
        ? worktreePath
        : Option.isSome(project)
          ? project.value.workspaceRoot
          : process.cwd();

      const promptToRun =
        needRecent && needResponse && context.combinedPrompt !== null
          ? context.combinedPrompt
          : needResponse && !needRecent && context.finalResponsePrompt !== null
            ? context.finalResponsePrompt
            : context.recentPrompt!;

      const generated = yield* deps.textGeneration
        .generateTranscriptionPostProcessing({
          cwd,
          prompt: promptToRun,
          modelSelection: projectSettings.textGenerationModelSelection,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ThreadSummarizeStatusError({
                message: cause.detail || "Thread status summary generation failed.",
              }),
          ),
        );

      const generatedMs = yield* readNowMs();
      const generatedAt = DateTime.formatIso(DateTime.makeUnsafe(generatedMs));

      let nextRecent = cachedRecent?.summary ?? null;
      let nextResponse = !context.isRunning ? (cachedResponse?.summary ?? null) : null;

      if (needRecent && needResponse && context.combinedPrompt !== null) {
        const parsed = parseCombinedStatusOutput(generated.transcription);
        if (parsed.recentSummary) nextRecent = parsed.recentSummary;
        if (parsed.finalResponseSummary) nextResponse = parsed.finalResponseSummary;
      } else if (needResponse && !needRecent) {
        const cleaned = sanitizeStatusSummary(generated.transcription, MAX_RESPONSE_SUMMARY_CHARS);
        if (cleaned) nextResponse = cleaned;
      } else {
        const cleaned = sanitizeStatusSummary(generated.transcription, MAX_SUMMARY_CHARS, {
          stripTrailingPeriod: true,
        });
        if (cleaned) nextRecent = cleaned;
      }

      if (!nextRecent && !nextResponse) {
        return yield* new ThreadSummarizeStatusError({
          message: "Text model returned an empty status summary.",
        });
      }

      if (needRecent && nextRecent) {
        setBounded(
          recentCache,
          input.threadId,
          {
            summary: nextRecent,
            fingerprint: context.fingerprint,
            generatedAt,
            generatedAtMs: generatedMs,
            activeRunId: context.activeRunId,
            hasPendingRequest: context.hasPendingRequest,
          },
          MAX_RECENT_CACHE_ENTRIES,
        );
      }

      if (needResponse && responseKey !== null && nextResponse) {
        setBounded(
          responseCache,
          responseKey,
          {
            summary: nextResponse,
            generatedAt,
          },
          MAX_RESPONSE_CACHE_ENTRIES,
        );
      }

      yield* persistToDisk;

      return {
        summary: nextRecent ?? nextResponse ?? "",
        recentSummary: nextRecent,
        currentActivity: context.currentActivity,
        finalResponseSummary: context.isRunning ? null : nextResponse,
        completedResponseKey: responseKey,
        needsGeneration: false,
        fingerprint: context.fingerprint,
        generatedAt,
      };
    });

    const exit = yield* Effect.exit(runSummary);
    inFlight.delete(dedupeKey);
    yield* Deferred.done(deferred, exit);
    return yield* exit;
  });
}

const sharedSummarizers = new WeakMap<object, ReturnType<typeof createThreadStatusSummarizer>>();

export function getSharedThreadStatusSummarizer(deps: ThreadStatusSummarizerDeps) {
  const existing = sharedSummarizers.get(deps.threads);
  if (existing !== undefined) return existing;
  const created = createThreadStatusSummarizer(deps);
  sharedSummarizers.set(deps.threads, created);
  return created;
}
