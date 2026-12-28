import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { ConnectionTransientError } from "../connection/model.ts";
import {
  createConversationActivityAtom,
  environmentAvailability,
  environmentConversations,
} from "./conversations.ts";
import { presentThreadShell } from "./models.ts";
import {
  applyMultiplayerEvent,
  type MultiplayerState,
  recallMultiplayer,
  rememberMultiplayer,
  sharedTimelineEntries,
} from "./multiplayer.ts";
import { v2Projection, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { hasUnseenCompletion } from "./threadStatus.ts";

const environmentId = EnvironmentId.make("shared");
const bob = MemberId.make("bob");
const root = ThreadId.make("plan");
const bobs = ThreadId.make("plan:bob");
const unread = ThreadId.make("alice-only");
const at = (minute: number) => DateTime.makeUnsafe(`2026-01-01T10:0${minute}:00.000Z`);

const member = (id: MemberId, name: string) => ({
  id,
  name,
  osUser: name.toLowerCase(),
  problem: null,
  removed: false,
  devices: 1,
});

/** Bob's view: he joined Alice's plan and not her other conversation. */
const state: MultiplayerState = applyMultiplayerEvent(null, {
  type: "snapshot",
  people: {
    shared: true,
    me: bob,
    canManage: true,
    members: [member(OWNER_MEMBER_ID, "Alice"), member(bob, "Bob")],
    invites: [],
    accounts: [],
    servicesUser: null,
    services: [],
    instructions: "Be kind.",
    problem: null,
    links: [],
  },
  threads: [
    { threadId: root, conversationId: root, memberId: OWNER_MEMBER_ID },
    { threadId: bobs, conversationId: root, memberId: bob },
    { threadId: unread, conversationId: unread, memberId: OWNER_MEMBER_ID },
  ],
  participation: [{ conversationId: root, memberId: bob, joined: true }],
})!;

const shell = (
  id: ThreadId,
  fields: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell => ({
  ...v2ThreadShell,
  id,
  itemCount: 2,
  latestUserMessageAt: at(1),
  latestUserAuthoredMessageAt: at(1),
  latestRunId: RunId.make(`run:${id}`),
  latestRunRequestedAt: at(1),
  latestRunCompletedAt: at(2),
  status: "idle",
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: at(3),
  ...fields,
});
const present = (threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
  threads.map((thread) => presentThreadShell(environmentId, thread));

describe("unread state of a shared conversation", () => {
  const activityAtom = createConversationActivityAtom(() => Atom.make(state));
  const mark = AtomRegistry.make().get(activityAtom(environmentId));
  const isUnread = (alices: Partial<OrchestrationV2ThreadShell>) => {
    const [hers, his] = present(mark([shell(root, alices), shell(bobs)]));
    expect(hasUnseenCompletion(hers!)).toBe(false);
    return hasUnseenCompletion(his!);
  };

  it("turns unread when someone else writes or their agent finishes, and not for a stopped one", () => {
    expect(isUnread({})).toBe(false);
    expect(isUnread({ lastVisitedAt: at(9), latestRunCompletedAt: at(4) })).toBe(true);
    expect(isUnread({ latestUserAuthoredMessageAt: at(4) })).toBe(true);
    expect(isUnread({ status: "running", latestRunCompletedAt: null })).toBe(false);
    expect(
      isUnread({ lastVisitedAt: at(9), status: "interrupted", latestRunCompletedAt: at(4) }),
    ).toBe(false);
  });

  it("keeps a row's identity until others say something new", () => {
    const [hers, his] = [shell(root), shell(bobs)];
    const first = mark([hers, his]);
    expect(mark([{ ...hers, title: "Renamed" }, his])[1]).toBe(first[1]);
    expect(mark([{ ...hers, latestRunCompletedAt: at(5) }, his])[1]).not.toBe(first[1]);
  });
});

describe("an environment's conversations", () => {
  const settled = { settledOverride: "settled", settledAt: at(5) } as const;

  it("lists one row for each, in which everyone's work counts", () => {
    const threads = [
      shell(root, { status: "running", latestRunCompletedAt: null, ...settled }),
      shell(bobs, { latestRunCompletedAt: at(6) }),
      shell(unread),
    ];
    const [plan, other, ...rest] = environmentConversations(present(threads), state);
    expect(rest).toEqual([]);
    expect(plan).toMatchObject({
      threadId: bobs,
      joined: true,
      settled: false,
      statusThread: { id: root },
      lastActivityAt: "2026-01-01T10:06:00.000Z",
    });
    expect(plan!.people.map(({ name }) => name)).toEqual(["Alice", "Bob"]);
    expect(other).toMatchObject({ threadId: unread, joined: false });
  });

  it("is settled once everyone who wrote in it has settled", () => {
    const rows = (his: Partial<OrchestrationV2ThreadShell>) =>
      environmentConversations(present([shell(root, settled), shell(bobs, his)]), state);
    expect(rows({})[0]!.settled).toBe(false);
    expect(rows(settled)[0]!.settled).toBe(true);
    // Joining and writing nothing does not hold it open for everyone.
    expect(rows({ itemCount: 0 })[0]!.settled).toBe(true);
  });

  it("opens Bob's thread also while only Alice's is loaded, and is flat when personal", () => {
    expect(environmentConversations(present([shell(root)]), state)[0]!.threadId).toBe(bobs);
    const personal = environmentConversations(present([shell(root), shell(bobs)]), null);
    expect(personal.map(({ joined, people }) => [joined, people.length])).toEqual([
      [true, 0],
      [true, 0],
    ]);
  });
});

it("remembers who takes part where, and nothing that needs a connection", () => {
  const remembered = rememberMultiplayer(state);
  expect(remembered).not.toContain("Be kind.");
  const recalled = recallMultiplayer(remembered)!;
  expect(recalled.threads).toEqual(state.threads);
  expect(recalled.joined).toEqual(state.joined);
  expect(recalled.people).toMatchObject({ me: bob, canManage: false });
  expect(recallMultiplayer("{}")).toBeNull();
  expect(recallMultiplayer(null)).toBeNull();
});

it("says that someone settled their thread, unless they never wrote in it", () => {
  const alice = { id: OWNER_MEMBER_ID, name: "Alice" };
  const written: typeof v2Projection = {
    ...v2Projection,
    messages: [
      {
        id: MessageId.make("hello"),
        threadId: v2Projection.thread.id,
        runId: null,
        nodeId: null,
        createdBy: "user",
        creationSource: "web",
        role: "user",
        text: "Hello",
        attachments: [],
        streaming: false,
        createdAt: at(1),
        updatedAt: at(1),
      },
    ],
  };
  const settle = (projection: typeof v2Projection) =>
    sharedTimelineEntries(
      {
        ...projection,
        thread: { ...projection.thread, settledOverride: "settled", settledAt: at(7) },
      },
      alice,
    ).filter(({ activity }) => activity.type === "settled");
  expect(settle(written)).toMatchObject([
    { createdAt: "2026-01-01T10:07:00.000Z", author: "person", text: "" },
  ]);
  expect(settle(v2Projection)).toEqual([]);
  expect(
    sharedTimelineEntries(written, alice).some(({ activity }) => activity.type === "settled"),
  ).toBe(false);
});

it("calls an environment offline once it has failed to answer for a while", () => {
  const lastFailure = new ConnectionTransientError({ reason: "network", detail: "No answer" });
  const retrying = (attempt: number) =>
    environmentAvailability("reconnecting", "cached", { attempt, lastFailure, stage: "opening" });
  expect([1, 3, 4, 40].map(retrying)).toEqual(["connecting", "connecting", "offline", "offline"]);
  expect(
    environmentAvailability("reconnecting", "cached", {
      attempt: 40,
      stage: "opening",
      lastFailure: new ConnectionTransientError({ reason: "approval-pending", detail: "Wait" }),
    }),
  ).toBe("connecting");
  expect(
    environmentAvailability("reconnecting", "cached", {
      attempt: 40,
      stage: "synchronizing",
      lastFailure,
    }),
  ).toBe("syncing");
});
