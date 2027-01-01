import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { ConnectionBlockedError, ConnectionTransientError } from "../connection/model.ts";
import {
  environmentAvailability,
  environmentPageRows,
  filterEnvironmentRows,
} from "./environmentPage.ts";
import { applyThreadFollowsEvent } from "./follows.ts";
import { presentThreadShell } from "./models.ts";
import type { MultiplayerState } from "./multiplayer.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

const id = ThreadId.make;
const bob = MemberId.make("bob");

/** A thread whose last message came at this minute. */
const thread = (name: string, minute: number) =>
  presentThreadShell(EnvironmentId.make("shared"), {
    ...v2ThreadShell,
    id: id(name),
    latestRunId: null,
    latestUserMessageAt: DateTime.makeUnsafe(`2026-01-01T10:0${minute}:00.000Z`),
  });

it("lists newest first and keeps threads that follow each other together", () => {
  const graph = applyThreadFollowsEvent(null, {
    type: "snapshot",
    follows: [
      { threadId: id("plan"), sourceThreadId: id("plan:bob") },
      { threadId: id("plan:bob"), sourceThreadId: id("plan") },
      // One way only, so each keeps its own place.
      { threadId: id("notes"), sourceThreadId: id("plan") },
    ],
  });
  const state = {
    people: {
      me: bob,
      members: [
        { id: OWNER_MEMBER_ID, name: "Alice" },
        { id: bob, name: "Bob" },
      ],
    },
    threads: new Map([[id("plan:bob"), { threadId: id("plan:bob"), memberId: bob }]]),
  } as unknown as MultiplayerState;
  const threads = [thread("plan", 1), thread("notes", 3), thread("plan:bob", 5), thread("old", 0)];

  const shared = environmentPageRows(threads, state, graph);
  expect(shared.map(({ thread, member, mine }) => [thread.id, member?.name, mine])).toEqual([
    ["plan:bob", "Bob", true],
    ["plan", "Alice", false],
    ["notes", "Alice", false],
    ["old", "Alice", false],
  ]);
  expect(filterEnvironmentRows(shared, "@bob")).toEqual([shared[0]]);
  expect(shared[0]!.groupId).toBe(shared[1]!.groupId);

  const personal = environmentPageRows(threads, null, null);
  expect(personal.map(({ thread, member, mine }) => [thread.id, member, mine])).toEqual([
    ["plan:bob", null, true],
    ["notes", null, true],
    ["plan", null, true],
    ["old", null, true],
  ]);
});

it("does not call an environment offline that only needs its person to sign in", () => {
  const ended = (failureCause: "sign_in_required" | "sign_in_or_link_required") =>
    environmentAvailability("error", "cached", {
      attempt: 40,
      stage: "opening",
      lastFailure: new ConnectionBlockedError({
        reason: "authentication",
        failureCause,
        detail: "Sign in again",
      }),
    });
  expect(ended("sign_in_required")).toBe("signed-out");
  expect(ended("sign_in_or_link_required")).toBe("signed-out");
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
