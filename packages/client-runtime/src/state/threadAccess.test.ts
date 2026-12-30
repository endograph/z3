import { MemberId, NormalizedEmail } from "@t3tools/contracts/multiplayer";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";

import type { MultiplayerState, ThreadAccess } from "./multiplayer.ts";
import { hasLiveLink, openedCount, threadPeople } from "./threadAccess.ts";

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
