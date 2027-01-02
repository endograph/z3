import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { it as effectIt } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadStatusSummaryContext,
  createThreadStatusSummarizer,
  extractCommandProgramName,
  extractCurrentWorkingActivity,
  parseCombinedStatusOutput,
  sanitizeStatusSummary,
} from "./ThreadStatusSummaryService.ts";

const THREAD_ID = ThreadId.make("thread-1");
const PROJECT_ID = ProjectId.make("project-1");

function makeRun(ordinal: number, status: OrchestrationV2Run["status"]): OrchestrationV2Run {
  return {
    id: RunId.make(`run-${ordinal}`),
    threadId: THREAD_ID,
    ordinal,
    status,
    requestedAt: DateTime.makeUnsafe(`2026-12-09T12:0${ordinal}:00.000Z`),
    startedAt: DateTime.makeUnsafe(`2026-12-09T12:0${ordinal}:01.000Z`),
    completedAt:
      status === "running" ? null : DateTime.makeUnsafe(`2026-12-09T12:0${ordinal}:30.000Z`),
  } as unknown as OrchestrationV2Run;
}

function makeMessage(
  index: number,
  role: "user" | "assistant",
  text: string,
  runOrdinal: number,
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(`msg-${index}`),
    threadId: THREAD_ID,
    runId: RunId.make(`run-${runOrdinal}`),
    nodeId: null,
    role,
    text,
    streaming: false,
    attachments: [],
    createdAt: DateTime.makeUnsafe(`2026-12-09T12:00:0${Math.min(index, 9)}.000Z`),
    updatedAt: DateTime.makeUnsafe(`2026-12-09T12:00:0${Math.min(index, 9)}.000Z`),
  } as unknown as OrchestrationV2ConversationMessage;
}

describe("ThreadStatusSummaryService", () => {
  effectIt.effect("says of a captain what it says of itself, and reads nothing it wrote", () =>
    Effect.gen(function* () {
      for (const status of ["Two threads on the login bug", undefined]) {
        const summarize = createThreadStatusSummarizer({
          threads: {
            getThreadRecords: () =>
              Effect.succeed({
                thread: {
                  id: THREAD_ID,
                  projectId: PROJECT_ID,
                  captain: { promotedAt: "2026-12-09T12:00:00.000Z", status },
                },
                runs: [makeRun(1, "completed")],
                messages: [makeMessage(1, "assistant", "HIDDEN reply", 1)],
                turnItems: [],
                runtimeRequests: [],
              }),
          },
          textGeneration: {
            generateTranscriptionPostProcessing: () => Effect.die("No model reads a captain"),
          },
          fileSystem: {},
        } as unknown as Parameters<typeof createThreadStatusSummarizer>[0]);
        const result = yield* summarize({ threadId: THREAD_ID, force: true });
        expect(result).toMatchObject({
          summary: status ?? "",
          currentActivity: null,
          finalResponseSummary: null,
          needsGeneration: false,
        });
        expect(JSON.stringify(result)).not.toContain("HIDDEN");
      }
    }),
  );

  it("extracts 1-line deterministic live activity matching the thread timeline verbatim", () => {
    expect(extractCommandProgramName("./scripts/z3-mobile-build.sh --force")).toBe(
      "z3-mobile-build.sh",
    );
    expect(extractCommandProgramName("cd ~/dev/foxnet && ./scripts/z3-mobile-build.sh")).toBe(
      "z3-mobile-build.sh",
    );
    expect(extractCommandProgramName("zsh -lc 'CI=1 pnpm test'")).toBe("pnpm");

    const runningRun = makeRun(2, "running");
    const cmdItem = {
      id: TurnItemId.make("item-1"),
      threadId: THREAD_ID,
      runId: runningRun.id,
      ordinal: 1,
      status: "running",
      title: null,
      type: "command_execution",
      input: "cd ~/dev/foxnet && ./scripts/z3-mobile-build.sh --release\necho done",
      startedAt: DateTime.makeUnsafe("2026-12-09T12:02:05.000Z"),
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-12-09T12:02:05.000Z"),
    } as unknown as OrchestrationV2TurnItem;

    expect(
      extractCurrentWorkingActivity({
        runs: [runningRun],
        turnItems: [cmdItem],
        runtimeRequests: [],
      }),
    ).toBe("Running z3-mobile-build.sh");

    const reasoningItem = {
      id: TurnItemId.make("item-2"),
      threadId: THREAD_ID,
      runId: runningRun.id,
      ordinal: 2,
      status: "running",
      title: null,
      type: "reasoning",
      text: "Checking why mobile boot hangs",
      streaming: true,
      startedAt: DateTime.makeUnsafe("2026-12-09T12:02:08.000Z"),
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-12-09T12:02:08.000Z"),
    } as unknown as OrchestrationV2TurnItem;

    expect(
      extractCurrentWorkingActivity({
        runs: [runningRun],
        turnItems: [cmdItem, reasoningItem],
        runtimeRequests: [],
      }),
    ).toBe("Checking why mobile boot hangs");

    expect(
      extractCurrentWorkingActivity({
        runs: [makeRun(2, "completed")],
        turnItems: [cmdItem],
        runtimeRequests: [],
      }),
    ).toBeNull();
  });

  it("parses combined terse RECENT and full RESPONSE sections cleanly", () => {
    const parsed = parseCombinedStatusOutput(
      "RECENT: Investigating a mobile startup failure.\nRESPONSE: Updated t3-bots.patch and handed off to Fox for rebuild.",
    );
    expect(parsed.recentSummary).toBe("Investigating a mobile startup failure");
    expect(parsed.finalResponseSummary).toBe(
      "Updated t3-bots.patch and handed off to Fox for rebuild.",
    );
    expect(
      sanitizeStatusSummary('```text\n"Doing code review."\n```', 72, {
        stripTrailingPeriod: true,
      }),
    ).toBe("Doing code review");
  });

  it("strips injected boilerplate and suppresses completedResponseKey while working", () => {
    const runs = [makeRun(1, "completed"), makeRun(2, "running")];
    const messages = [
      makeMessage(1, "assistant", "Previous completed reply.", 1),
      makeMessage(
        2,
        "user",
        "<t3_code_instructions>LONG BOILERPLATE</t3_code_instructions><user_request>Build top-anchored modal</user_request>",
        2,
      ),
    ];
    const turnItems: OrchestrationV2TurnItem[] = [
      {
        id: TurnItemId.make("item-1"),
        threadId: THREAD_ID,
        runId: RunId.make("run-2"),
        ordinal: 1,
        status: "running",
        title: null,
        type: "file_change",
        fileName: "apps/web/src/components/sidebar/StatusRailPopover.tsx",
        startedAt: DateTime.makeUnsafe("2026-12-09T12:02:05.000Z"),
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-12-09T12:02:05.000Z"),
      } as unknown as OrchestrationV2TurnItem,
    ];

    const context = buildThreadStatusSummaryContext({
      thread: { id: THREAD_ID, title: "Bots modal polish" },
      runs,
      messages,
      turnItems,
      runtimeRequests: [],
    });

    expect(context.isRunning).toBe(true);
    expect(context.currentActivity).toBe("Editing StatusRailPopover.tsx");
    expect(context.completedResponseKey).toBeNull();
    expect(context.recentPrompt).not.toContain("LONG BOILERPLATE");
    expect(context.recentPrompt).toContain("Build top-anchored modal");
  });

  effectIt.effect(
    "supports cacheOnly fast reads, suppresses final response while working, and persists completed response summaries on disk",
    () =>
      Effect.gen(function* () {
        let clockMs = Date.parse("2026-12-09T12:10:00.000Z");
        let runStatus: OrchestrationV2Run["status"] = "running";
        let calls = 0;
        const disk = new Map<string, string>();

        const makeDeps = () => ({
          nowMs: () => clockMs,
          stateDir: "/tmp/state",
          path: { join: (...parts: string[]) => parts.join("/") },
          threads: {
            getThreadRecords: (() =>
              Effect.succeed({
                thread: {
                  id: THREAD_ID,
                  projectId: PROJECT_ID,
                  title: "Fox build",
                  worktreePath: null,
                } as unknown as OrchestrationV2AppThread,
                runs: [makeRun(1, runStatus)],
                messages:
                  runStatus === "running"
                    ? [makeMessage(1, "user", "Rebuild Z3 on .5967", 1)]
                    : [
                        makeMessage(1, "user", "Rebuild Z3 on .5967", 1),
                        makeMessage(2, "assistant", "Z3 .5967 is built and installed.", 1),
                      ],
                turnItems: [
                  {
                    id: TurnItemId.make("item-1"),
                    threadId: THREAD_ID,
                    runId: RunId.make("run-1"),
                    ordinal: 1,
                    status: runStatus === "running" ? "running" : "completed",
                    title: null,
                    type: "command_execution",
                    input: "bun run build:mobile",
                    startedAt: DateTime.makeUnsafe("2026-12-09T12:01:05.000Z"),
                    completedAt: null,
                    updatedAt: DateTime.makeUnsafe("2026-12-09T12:01:05.000Z"),
                  } as unknown as OrchestrationV2TurnItem,
                ],
                runtimeRequests: [],
              })) as unknown as Parameters<
              typeof createThreadStatusSummarizer
            >[0]["threads"]["getThreadRecords"],
          },
          projects: {
            getById: () =>
              Effect.succeedSome({
                workspaceRoot: "/tmp/project",
              }) as unknown as ReturnType<
                Parameters<typeof createThreadStatusSummarizer>[0]["projects"]["getById"]
              >,
          },
          serverSettings: {
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          },
          textGeneration: {
            generateTranscriptionPostProcessing: ({ prompt }: { readonly prompt: string }) =>
              Effect.sync(() => {
                calls += 1;
                if (prompt.includes("RECENT:") && prompt.includes("RESPONSE:")) {
                  return {
                    transcription:
                      "RECENT: Rebuilding Z3 mobile on nightly .5967.\nRESPONSE: Built and installed Z3 .5967 on iPhone.",
                  };
                }
                return { transcription: `Recent summary #${calls}` };
              }),
          },
          fileSystem: {
            exists: () => Effect.succeed(false),
            readFileString: (filePath: string) => {
              const found = disk.get(filePath);
              return found !== undefined
                ? Effect.succeed(found)
                : Effect.fail(new Error("ENOENT") as never);
            },
            writeFileString: (filePath: string, content: string) =>
              Effect.sync(() => {
                disk.set(filePath, content);
              }),
          },
        });

        const summarizer = createThreadStatusSummarizer(makeDeps());

        // 1. cacheOnly while working -> instant live currentActivity, 0 LLM calls.
        const fastWorking = yield* summarizer({ threadId: THREAD_ID, cacheOnly: true });
        expect(fastWorking.currentActivity).toBe("Running bun");
        expect(fastWorking.finalResponseSummary).toBeNull();
        expect(fastWorking.needsGeneration).toBe(true);
        expect(calls).toBe(0);

        // 2. Full call while working -> generates recentSummary only, still no finalResponseSummary.
        const fullWorking = yield* summarizer({ threadId: THREAD_ID });
        expect(fullWorking.recentSummary).toBe("Recent summary #1");
        expect(fullWorking.currentActivity).toBe("Running bun");
        expect(fullWorking.finalResponseSummary).toBeNull();
        expect(calls).toBe(1);

        // 3. Thread transitions to completed -> 1 combined LLM call populates both & persists to disk.
        runStatus = "completed";
        clockMs += 30_000;
        const completed = yield* summarizer({ threadId: THREAD_ID });
        expect(completed.currentActivity).toBeNull();
        expect(completed.recentSummary).toBe("Rebuilding Z3 mobile on nightly .5967");
        expect(completed.finalResponseSummary).toBe("Built and installed Z3 .5967 on iPhone.");
        expect(completed.completedResponseKey).toBe("thread-1:run-1:msg-2");
        expect(calls).toBe(2);

        // 4. Fresh summarizer instance (simulating server restart) loads disk cache with 0 LLM calls.
        const restartedSummarizer = createThreadStatusSummarizer(makeDeps());
        const afterRestart = yield* restartedSummarizer({ threadId: THREAD_ID });
        expect(afterRestart.recentSummary).toBe("Rebuilding Z3 mobile on nightly .5967");
        expect(afterRestart.finalResponseSummary).toBe("Built and installed Z3 .5967 on iPhone.");
        expect(afterRestart.needsGeneration).toBe(false);
        expect(calls).toBe(2);
      }),
  );

  it("includes pending runtime requests in live activity and fingerprint", () => {
    const req: OrchestrationV2RuntimeRequest = {
      id: RuntimeRequestId.make("req-1"),
      nodeId: NodeId.make("node-1"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: { type: "message" },
      createdAt: DateTime.makeUnsafe("2026-12-09T12:05:00.000Z"),
      resolvedAt: null,
    };
    const context = buildThreadStatusSummaryContext({
      thread: { id: THREAD_ID, title: "Deploy check" },
      runs: [makeRun(1, "running")],
      messages: [makeMessage(1, "user", "Check deployment", 1)],
      turnItems: [],
      runtimeRequests: [req],
    });
    expect(context.hasPendingRequest).toBe(true);
    expect(context.currentActivity).toBe("Waiting for user input");
    expect(context.recentPrompt).toContain("Pending requests: user_input");
  });
});
