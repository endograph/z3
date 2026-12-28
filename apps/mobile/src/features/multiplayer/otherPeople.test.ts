import type { SharedTimelineEntry } from "@t3tools/client-runtime/state/follows";
import {
  applyMultiplayerEvent,
  type MultiplayerState,
} from "@t3tools/client-runtime/state/multiplayer";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeRawThreadShell } from "../../test-fixtures";
import {
  idleThreadShell,
  mergeSharedMessages,
  myThreads,
  quietOtherPeople,
  threadMemberId,
} from "./otherPeople";

const home = EnvironmentId.make("home");
const work = EnvironmentId.make("work");
const me = MemberId.make("me");
const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const id = ThreadId.make;

const member = (memberId: MemberId, name: string) => ({
  id: memberId,
  name,
  osUser: name.toLowerCase(),
  problem: null,
  removed: false,
  devices: 1,
});

const state = applyMultiplayerEvent(null, {
  type: "snapshot",
  people: {
    shared: true,
    canShare: true,
    canManage: false,
    me,
    members: [member(OWNER_MEMBER_ID, "Owner"), member(me, "Me")],
  } as unknown as MultiplayerState["people"],
  threads: [
    { threadId: id("mine"), memberId: me },
    { threadId: id("theirs"), memberId: OWNER_MEMBER_ID },
  ],
})!;
const shared = new Map([[work, state]]);

const asking = (threadId: string, parent: string | null = null): OrchestrationV2ThreadShell =>
  makeRawThreadShell({
    id: id(threadId),
    lineage: {
      rootThreadId: id(parent ?? threadId),
      parentThreadId: parent === null ? null : id(parent),
      relationshipToParent: parent === null ? null : "subagent",
    },
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make(`request-${threadId}`),
      kind: "command",
      createdAt: now,
    },
  });

const snapshotOf = (threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
  ({ threads }) as unknown as OrchestrationV2ShellSnapshot;

describe("whose request it is", () => {
  it("keeps this person's requests and drops everyone else's", () => {
    const quiet = quietOtherPeople(
      state,
      snapshotOf([asking("mine"), asking("theirs"), asking("older-than-sharing")]),
    );
    expect(quiet.threads.map((thread) => thread.pendingRuntimeRequest?.id ?? null)).toEqual([
      "request-mine",
      null,
      null,
    ]);
  });

  it("gives a subagent without a record to whoever its parent belongs to", () => {
    const nested = [asking("nested", "child"), asking("child", "mine"), asking("other", "theirs")];
    const quiet = quietOtherPeople(state, snapshotOf(nested));
    expect(quiet.threads.map((thread) => thread.pendingRuntimeRequest !== null)).toEqual([
      true,
      true,
      false,
    ]);
    expect(threadMemberId(state, asking("other", "theirs"))).toBe(OWNER_MEMBER_ID);
  });

  it("returns the same snapshot and rows while nothing changes", () => {
    const own = snapshotOf([asking("mine")]);
    expect(quietOtherPeople(state, own)).toBe(own);
    const theirs = snapshotOf([asking("theirs")]);
    expect(quietOtherPeople(state, theirs).threads[0]).toBe(
      quietOtherPeople(state, theirs).threads[0],
    );
  });

  it("leaves nothing to stop or answer in another person's thread", () => {
    const thread = presentThreadShell(work, idleThreadShell(asking("theirs")));
    expect(thread).toMatchObject({
      latestRun: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingBackgroundTasks: [],
    });
  });
});

describe("thread filter", () => {
  const thread = (environmentId: EnvironmentId, threadId: string) =>
    presentThreadShell(environmentId, makeRawThreadShell({ id: id(threadId) }));
  const ids = (threads: ReadonlyArray<{ readonly id: ThreadId }>) => threads.map(({ id }) => id);

  it("keeps this person's threads and every thread of a personal environment", () => {
    const threads = [thread(home, "anything"), thread(work, "mine"), thread(work, "theirs")];
    expect(ids(myThreads(shared, threads))).toEqual(["anything", "mine"]);
    expect(myThreads(new Map(), threads)).toBe(threads);
  });
});

describe("mergeSharedMessages", () => {
  const entry = (entryId: string, createdAt: string) =>
    ({ id: entryId, createdAt }) as SharedTimelineEntry;
  const row = (rowId: string, createdAt: string) => ({ id: rowId, createdAt });

  it("places messages by time and working agents last", () => {
    const rows = [row("a", "2026-01-01T00:00:01Z"), row("c", "2026-01-01T00:00:03Z")];
    const merged = mergeSharedMessages(rows, [
      entry("b", "2026-01-01T00:00:02Z"),
      entry("d", "9999"),
    ]);
    expect(merged.map(({ id }) => id)).toEqual(["a", "b", "c", "d"]);
    expect(mergeSharedMessages(rows, [])).toBe(rows);
  });
});
