import { expect, it } from "@effect/vitest";

import {
  followJoinLink,
  isMemberPairingUrl,
  memberLinkHosts,
  memberPairingUrl,
} from "./memberLink.ts";

it("takes invitations to a commons or a thread out of any link, and no pairing link", () => {
  const { invitation } = memberLinkHosts("links.example", "work.example");
  const thread = `https://home.example/pair#token=z3t_${"a".repeat(43)}`;
  expect(invitation(thread)).toBe(thread);
  expect(invitation(`z3://pair?pairingUrl=${encodeURIComponent(thread)}`)).toBe(thread);
  expect(invitation("https://links.example/join#token=x&shared=1")).toBe(
    "https://work.example/pair#token=x&shared=1",
  );
  expect(invitation("https://links.example/join")).toBe("https://work.example/join");
  for (const other of ["https://home.example/pair#token=x", thread.slice(0, -1)]) {
    expect(invitation(other)).toBeNull();
  }
});

it("moves only pairing links between the link host and its environment", () => {
  const hosts = memberLinkHosts("links.example", "work.example");
  const direct = memberPairingUrl("https://work.example/settings", "a+b");
  const sent = hosts.forSharing(direct);
  expect(sent).toBe("https://links.example/join#token=a%2Bb&shared=1");
  expect(hosts.forServer(sent)).toBe(direct);
  expect(hosts.forServer("https://work.example/join#token=x")).toBe(
    "https://work.example/pair#token=x",
  );
  expect(memberPairingUrl("https://work.example/settings", "z3m_auto")).toBe(
    "https://work.example/join",
  );
  expect(hosts.forSharing("https://work.example/join")).toBe("https://links.example/join");
  expect(hosts.forServer("https://links.example/join")).toBe("https://work.example/join");
  expect(isMemberPairingUrl(direct)).toBe(true);
  expect(isMemberPairingUrl("https://work.example/join")).toBe(true);
  expect(isMemberPairingUrl("https://work.example/pair#token=x")).toBe(false);
  expect(memberLinkHosts().forSharing(direct)).toBe(direct);
  for (const other of [
    "https://links.example.evil.example/join#token=x",
    "https://links.example/other#token=x",
    "https://links.example/pair",
    "http://links.example/join#token=x",
    "z3://threads/project/thread",
  ]) {
    expect(hosts.forServer(other)).toBe(other);
  }
});

it("follows an invitation's join address one step to the commons, and nowhere else", async () => {
  const pasted = "https://links.example/join#token=secret&shared=1";
  const asked: string[] = [];
  const follow = (link: string, location: string | null) =>
    followJoinLink(link, async (joinUrl) => {
      asked.push(joinUrl);
      return location;
    });
  expect(await follow(pasted, "https://work.example/join")).toBe(
    "https://work.example/join#token=secret&shared=1",
  );
  expect(await follow("https://links.example/join", "https://work.example/join")).toBe(
    "https://work.example/join",
  );
  // The address that is asked never learns the code.
  expect(asked).toEqual(["https://links.example/join", "https://links.example/join"]);
  for (const location of [
    null,
    "http://work.example/join",
    "https://work.example/pair",
    "https://name@work.example/join",
    "https://links.example/pair?join=1",
  ]) {
    expect(await follow(pasted, location)).toBe(pasted);
  }
  asked.length = 0;
  for (const other of [
    "http://links.example/join",
    "https://links.example/pair#token=x&shared=1",
    "https://links.example/join#token=x",
  ]) {
    expect(await follow(other, "https://work.example/join")).toBe(other);
  }
  expect(asked).toEqual([]);
});
