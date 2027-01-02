import { MemberId, type MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { expect, it } from "@effect/vitest";
import { mSource } from "gt-i18n";

import {
  addedPeople,
  addPeople,
  afterAdding,
  confirmInvites,
  dropInvitee,
  type InviteDraft,
  knownEmails,
  NO_INVITES,
  settleInvites,
  suggestName,
  typeInvites,
} from "./commonsShare.ts";
import { isMemberLinkUsed, newMemberLink } from "./memberPeople.ts";

const member = (name: string, devices: number, email?: string, removed = false) => ({
  id: MemberId.make(name),
  name,
  removed,
  devices,
  ...(email === undefined ? {} : { email }),
});
const people: MultiplayerPeople = {
  shared: true,
  me: MemberId.make("owner"),
  canManage: true,
  members: [
    member("owner", 1),
    member("Maya", 0, "maya@example.com"),
    member("Gone", 0, "gone@example.com", true),
  ],
  instructions: "",
  links: [],
  apps: [],
};
const known = knownEmails(people, [{ name: "Robin", email: "r2@example.com" }]);
const settle = (text: string, draft = NO_INVITES) => settleInvites(draft, text, known);
const added = ({ people }: InviteDraft) => people.map(({ email, name }) => `${name} ${email}`);

it("reads a pasted list, whatever separates it, and keeps what is no address in the field", () => {
  const draft = settle(
    [
      "alex@example.com, JO.LEE@example.com;priya@example.com r2@example.com",
      "Sam Weiß <sam@example.com>",
      '"Berg, Kim" <kim@example.com>, sam@example.com',
      'no-name@example.com Ada L. <ada@example.com> "lin@example.com" <lin@example.com>',
      "maya@example.com gone@example.com o'brien@example.com 'quoted@example.com'",
      "oops@example dana@@example.com, Ed <ed@example.com",
    ].join("\r\n"),
  );
  expect(added(draft)).toEqual([
    "Alex alex@example.com",
    "Jo Lee jo.lee@example.com",
    "Priya priya@example.com",
    "Robin r2@example.com",
    "Sam Weiß sam@example.com",
    "Berg, Kim kim@example.com",
    "No Name no-name@example.com",
    "Ada L. ada@example.com",
    "Lin lin@example.com",
    "Gone gone@example.com",
    "O'brien o'brien@example.com",
    "Quoted quoted@example.com",
  ]);
  expect(draft.here).toEqual(["maya@example.com"]);
  expect(draft.invalid).toEqual(["oops@example", "dana@@example.com", "Ed", "<ed@example.com"]);
  // Fixed in the field, they join the rest.
  const fixed = settle(draft.text.replace("oops@example,", "oops@example.com,"), draft);
  expect(added(fixed)).toHaveLength(13);
  expect(fixed.invalid).toHaveLength(3);
});

it("knows who is here by name on a server that sends no emails with members", () => {
  const older = { ...people, members: [member("owner", 1), member("Maya", 1)] };
  const contacts = [
    { name: "Maya", email: "maya@example.com" },
    { name: "Robin", email: "r2@example.com" },
  ];
  expect([...knownEmails(older, contacts).here]).toEqual(["maya@example.com"]);
  // Where emails are sent, someone else may have the same name.
  const [first, ...others] = contacts;
  const namesake = [{ ...first!, email: "maya@other.example.com" }, ...others];
  expect([...knownEmails(people, namesake).here]).toEqual(["maya@example.com"]);
});

it("never gives one person's public keys to another, and never drops them unsaid", async () => {
  const one = { ...settle("alex@example.com"), keys: "key" };
  expect(confirmInvites(one, known).ready).toBe(true);
  const two = settle("sam@example.com", one);
  expect(confirmInvites(two, known).ready).toBe(false);
  expect(dropInvitee(two, "sam@example.com")).toEqual(one);
  expect(dropInvitee(two, "alex@example.com").keys).toBe("");
  const result = { names: ["Alex"], byEmail: true, links: [], failed: [] };
  expect(afterAdding({ ...one, text: "typo@example" }, result).keys).toBe("");
  expect(afterAdding(one, { ...result, failed: one.people }).keys).toBe("key");
});

it("waits for the end of a typed address, and takes a pasted one at once", () => {
  const type = (text: string) =>
    [...text].reduce((draft, char) => typeInvites(draft, draft.text + char, known), NO_INVITES);
  expect(type("jo@example.com")).toMatchObject({ text: "jo@example.com", people: [] });
  expect(added(type("jo@example.com "))).toEqual(["Jo jo@example.com"]);
  expect(added(type("Jo Lee <jl@example.com>"))).toEqual(["Jo Lee jl@example.com"]);
  expect(added(typeInvites(NO_INVITES, "jo@example.com", known))).toHaveLength(1);
  expect(added(typeInvites(NO_INVITES, "a@example.com\nb@example.com", known))).toHaveLength(2);
  expect(typeInvites(type("jo@exam"), "jo@example", known).text).toBe("jo@example");
});

it("shows everyone's name before it adds them", () => {
  const typed = typeInvites(NO_INVITES, "jo@exampl", known);
  expect(confirmInvites(typed, known)).toMatchObject({ ready: false, draft: { people: [] } });
  const first = confirmInvites({ ...NO_INVITES, text: "jo@example.com typo@example" }, known);
  expect(first).toMatchObject({ ready: false, draft: { text: "typo@example" } });
  // A field that repeats its text keeps the note about it.
  expect(typeInvites(first.draft, "typo@example", known).invalid).toEqual(["typo@example"]);
  expect(confirmInvites(first.draft, known).ready).toBe(true);
});

it("suggests names that a person of a commons can have", () => {
  expect(suggestName("jo.lee+work@example.com")).toBe("Jo Lee");
  expect(suggestName("ann_marie.o-neil3@example.com")).toBe("Ann Marie O Neil3");
  expect(suggestName("4711@example.com")).toBe("4711");
  expect(suggestName(`${"x".repeat(60)}@example.com`)).toHaveLength(40);
});

it("adds who it can and keeps the others with the reason", async () => {
  const draft = settle("alex@example.com sam@example.com typo@example");
  const emptied = { ...draft.people[0]!, name: " " };
  const result = await addPeople(
    [emptied, draft.people[1]!],
    { keys: "", oneTimeLink: true },
    people,
    async (action) =>
      action.type === "member.invite" && action.name === "Alex"
        ? { token: "z3e_secret" }
        : { refused: "Offline" },
    mSource,
  );
  expect(result.names).toEqual(["Alex"]);
  expect(result.links).toMatchObject([{ name: "Alex", token: "z3e_secret" }]);
  // Their own link follows right below, so only the commons's own needs a word.
  expect(addedPeople(result, mSource)).toBe("Added Alex.");
  expect(addedPeople({ ...result, links: [] }, mSource)).toBe(
    "Added Alex. Z3 doesn’t email them, so send them the join link.",
  );
  const left = afterAdding(draft, result);
  expect(left.people).toMatchObject([{ email: "sam@example.com", problem: "Offline" }]);
  expect(left.text).toBe("typo@example");
});

it("never calls the commons's own link used", () => {
  const joined = { ...people, members: [member("Maya", 1)] };
  expect(isMemberLinkUsed(joined, { name: "Maya", token: "z3e_secret", devices: 0 })).toBe(true);
  expect(isMemberLinkUsed(joined, { name: "Maya", token: "z3m_auto", devices: 0 })).toBe(false);
});

it("tells people with the same name apart by who used their link", () => {
  const invite = (email: string) =>
    newMemberLink(
      people,
      "Sam",
      { type: "member.invite", name: "Sam", email, keys: [], link: true },
      { token: `z3e_${email}` },
    )!;
  const links = [invite("sam@example.com"), invite("sam@example.org")];
  const joined = {
    ...people,
    members: [member("Sam", 1, "sam@example.com"), member("Sam", 0, "sam@example.org")],
  };
  expect(links.map((link) => isMemberLinkUsed(joined, link))).toEqual([true, false]);
  const [first, second] = [member("Sam", 1), { ...member("Sam", 1), id: MemberId.make("Sam 2") }];
  const before = { ...people, members: [first, second] };
  const action = { type: "device.link", memberId: second.id } as const;
  const link = newMemberLink(before, "Sam", action, { token: "z3i_secret" })!;
  const other = { ...people, members: [{ ...first, devices: 2 }, second] };
  expect(isMemberLinkUsed(other, link)).toBe(false);
  expect(isMemberLinkUsed({ ...people, members: [{ ...second, devices: 2 }] }, link)).toBe(true);
});
