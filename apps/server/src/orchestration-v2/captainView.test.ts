import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { captainHistoryPage, captainProjection, makeCaptainStreamFilter } from "./captainView.ts";

const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`);
const captain = { promotedAt: DateTime.formatIso(at(10)), status: "SECRET status" };
const thread = {
  id: "t",
  projectId: "p",
  lineage: {},
  captain,
  linkedThreads: [{ title: "SECRET linked" }],
};
const records = (minute: number, text: string) => ({
  runs: [{ id: `run-${minute}`, requestedAt: at(minute), output: { text: "SECRET output" } }],
  nodes: [
    { id: `node-${minute}`, kind: "tool_call", startedAt: at(minute), title: text },
    { id: `root-${minute}`, kind: "root_turn", startedAt: at(minute) },
  ],
  subagents: [{ id: `task-${minute}`, startedAt: at(minute), prompt: text }],
  plans: [{ id: `plan-${minute}`, kind: "proposed_plan", runId: `run-${minute}`, markdown: text }],
  runtimeRequests: [{ id: `request-${minute}`, createdAt: at(minute), text }],
  messages: [
    { id: `message-${minute}`, role: "assistant", createdBy: "agent", createdAt: at(minute), text },
  ],
  checkpoints: [{ id: `checkpoint-${minute}`, capturedAt: at(minute), text }],
});
const earlier = records(5, "Open before");
const later = records(20, "SECRET later");
const projection = {
  thread,
  ...Object.fromEntries(
    Object.keys(earlier).map((key) => [
      key,
      [...earlier[key as keyof typeof earlier], ...later[key as keyof typeof later]],
    ]),
  ),
  turnItems: [],
  visibleTurnItems: [],
  providerThreads: [{ id: "native", pendingBackgroundTasks: [{ title: "SECRET job" }] }],
  contextHandoffs: [{ text: "SECRET handoff" }],
  contextTransfers: [{ text: "SECRET transfer" }],
} as unknown as OrchestrationV2ThreadProjection;

it("leaves every record of a captain's work out of what others get", () => {
  const shown = captainProjection(projection);
  expect(JSON.stringify(shown)).not.toContain("SECRET");
  expect(shown.nodes.map(({ id }) => id)).toEqual(["node-5", "root-5", "root-20"]);
  for (const key of ["subagents", "plans", "runtimeRequests", "messages", "checkpoints"] as const) {
    expect(shown[key]).toHaveLength(1);
  }
  expect(shown.runs).toHaveLength(2);
  const ordinary = { ...projection, thread: { ...projection.thread, captain: null } };
  expect(captainProjection(ordinary)).toBe(ordinary);

  const page = { items: [], subagents: projection.subagents, messages: projection.messages };
  expect(JSON.stringify(captainHistoryPage(captain, page as never))).not.toContain("SECRET");
});

it("follows a thread into and out of the role while it is read", () => {
  const filter = makeCaptainStreamFilter(null);
  const see = (type: string, payload: object) =>
    filter({ kind: "event", sequence: 1, event: { type, payload } } as never);
  const say = () => see("message.updated", later.messages[0]!);
  const delta = { kind: "text-delta", chunk: "SECRET" } as never;
  expect(say()).not.toBeNull();
  expect(filter(delta)).not.toBeNull();

  expect(JSON.stringify(see("thread.tool-overrides-updated", thread))).not.toContain("SECRET");
  expect([say(), filter(delta)]).toEqual([null, null]);
  for (const [type, payload] of [
    ["node.updated", later.nodes[0]!],
    ["subagent.updated", later.subagents[0]!],
    ["plan.updated", later.plans[0]!],
    ["runtime-request.updated", later.runtimeRequests[0]!],
    ["checkpoint.captured", later.checkpoints[0]!],
    ["a.type.nobody.knows.yet", { text: "SECRET" }],
  ] as const) {
    expect([type, see(type, payload)]).toEqual([type, null]);
  }
  expect(JSON.stringify(see("run.updated", later.runs[0]!))).not.toContain("SECRET");

  see("thread.tool-overrides-updated", { ...thread, captain: null });
  expect(say()).not.toBeNull();
});
