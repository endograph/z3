import { MemberId, NormalizedEmail } from "@t3tools/contracts/multiplayer";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "@effect/vitest";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { MultiplayerState, ThreadAccess } from "./multiplayer.ts";
import { mSource } from "gt-i18n";
import {
  hasLiveLink,
  openedCount,
  threadPeople,
  threadInviteOptions,
  threadSharingSummary,
} from "./threadAccess.ts";
import { createMarkedSharedAtom } from "./threadSharing.ts";

const threadId = ThreadId.make("thread");
const me = MemberId.make("me");
const member = (id: string, devices: number, removed = false) => ({
  id: MemberId.make(id),
  name: id,
  removed,
  devices,
});
const commons: MultiplayerState = {
  people: {
    shared: true,
    me,
    canManage: true,
    members: [member("me", 1), member("ana", 2), member("new", 0), member("gone", 0, true)],
    instructions: "",
    links: [],
    apps: [],
  },
  threads: new Map(),
};
const entry = {
  threadId,
  threadTitle: "Thread",
  createdAt: "2030-01-01T00:00:00.000Z",
  expiresAt: "2030-01-02T00:00:00.000Z",
};
const access: ThreadAccess = {
  type: "access",
  contacts: [],
  canShare: true,
  canInvite: true,
  entries: [
    {
      ...entry,
      id: "1",
      kind: "invited",
      name: "Sam",
      email: NormalizedEmail.make("sam@example.com"),
      opened: true,
      expiresAt: null,
    },
    { ...entry, id: "2", kind: "link", name: "anon1", unverifiedName: "Eve", opened: true },
    { ...entry, id: "3", kind: "link", name: "anon2", opened: false },
    { ...entry, id: "4", kind: "link", name: "anon1", opened: true, threadId: ThreadId.make("b") },
  ],
};

it("counts who can open the thread now, besides the viewer", () => {
  const at = (now: string) =>
    threadPeople({ threadId, commons, access, guestShare: null, now: Date.parse(now) });
  const people = at("2030-01-01T12:00:00.000Z");
  expect(people.map((person) => person.name)).toEqual(["ana", "new", "Sam", "anon1", "anon2"]);
  expect(openedCount(people)).toBe(3);
  expect(hasLiveLink(people)).toBe(true);

  const later = at("2030-01-02T00:00:00.000Z");
  expect(openedCount(later)).toBe(2);
  expect(hasLiveLink(later)).toBe(false);
});

it("counts someone who is both a member and invited once, and never the viewer", () => {
  const invited = (id: string, memberId: string) => ({
    ...entry,
    id,
    kind: "invited" as const,
    name: memberId,
    memberId: MemberId.make(memberId),
    opened: true,
    expiresAt: null,
  });
  const people = threadPeople({
    threadId,
    commons,
    access: { ...access, entries: [invited("1", "ana"), invited("2", "me"), invited("3", "new")] },
    guestShare: null,
    now: 0,
  });
  expect(openedCount(people, me)).toBe(2);
});

it("keeps existing access visible when sharing is off without counting unopened links", () => {
  const people = threadPeople({
    threadId,
    commons: null,
    access: { ...access, entries: [access.entries[2]!] },
    guestShare: null,
    now: 0,
  });
  expect(threadSharingSummary(false, people, null, mSource)).toEqual({
    count: 0,
    description: undefined,
  });
  expect(threadSharingSummary(false, [], null, mSource)).toBeNull();
  expect(threadSharingSummary(true, [], null, mSource)?.count).toBe(0);
});

it("moves the email setup message into the commons only when email invites are unavailable", () => {
  const disabled = { ...access, canInvite: false };
  expect(threadInviteOptions(disabled, commons)).toMatchObject({
    emailInvite: null,
    showEmailNote: true,
  });
  expect(threadInviteOptions(disabled, null)).toMatchObject({
    emailInvite: disabled,
    showEmailNote: false,
  });
  expect(threadInviteOptions(access, commons)).toMatchObject({
    emailInvite: access,
    showEmailNote: false,
  });
});

it("marks this person's own shared threads in a list, and only while someone can get in", () => {
  vi.useFakeTimers({ now: Date.parse("2030-01-01T12:00:00.000Z") });
  const registry = AtomRegistry.make();
  try {
    const home = EnvironmentId.make("home");
    const shared = EnvironmentId.make("commons");
    const thread = (id: string) => ThreadId.make(id);
    const theirs = { threadId: thread("theirs"), memberId: MemberId.make("ana") };
    const mine = { threadId, memberId: me };
    const state = {
      ...commons,
      // Nobody else has joined yet, and later members can read everything.
      people: { ...commons.people, members: [member("me", 1)] },
      threads: new Map([theirs, mine].map((row) => [row.threadId, row])),
    };
    const primaryAtom = Atom.make<EnvironmentId | null>(null);
    const homeAccess = Atom.make<ThreadAccess | null>({
      ...access,
      entries: [
        { ...access.entries[0]!, threadId: thread("pending"), opened: false },
        { ...access.entries[1]!, threadId: thread("link") },
        {
          ...access.entries[2]!,
          threadId: thread("expired"),
          expiresAt: "2030-01-01T11:00:00.000Z",
        },
      ],
    });
    const nothing = Atom.make(null);
    const commonsState = Atom.make<MultiplayerState | null>(state);
    const markedAtom = createMarkedSharedAtom({
      multiplayer: {
        accessAtom: (id) => (id === home ? homeAccess : nothing),
        stateAtom: (id) => (id === shared ? commonsState : nothing),
      } as Parameters<typeof createMarkedSharedAtom>[0]["multiplayer"],
      primaryEnvironmentIdAtom: primaryAtom,
    });
    const changes = new Map<string, boolean[]>();
    const watch = (environmentId: EnvironmentId, id: ThreadId) => {
      const seen: boolean[] = [];
      changes.set(id, seen);
      registry.subscribe(markedAtom({ environmentId, threadId: id }), (v) => seen.push(v), {
        immediate: true,
      });
    };
    for (const id of ["pending", "link", "expired", "private"]) watch(home, thread(id));
    watch(shared, threadId);
    watch(shared, theirs.threadId);
    expect(Object.fromEntries(changes)).toEqual({
      pending: [true],
      link: [true],
      expired: [false],
      private: [false],
      [threadId]: [true],
      theirs: [false],
    });

    // Its link ends: that row changes and no other.
    vi.advanceTimersByTime(12 * 60 * 60 * 1000);
    expect(changes.get("link")).toEqual([true, false]);
    expect(changes.get("pending")).toEqual([true]);
    expect(changes.get("private")).toEqual([false]);

    // Opened at the commons's own address, where every thread is shared.
    registry.set(primaryAtom, shared);
    expect(changes.get(threadId)).toEqual([true, false]);
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});
