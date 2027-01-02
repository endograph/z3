import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { expect, it } from "@effect/vitest";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import {
  followJoinLink,
  isMemberPairingUrl,
  memberLinkHosts,
  memberLinkStanding,
  memberPairingUrl,
  readLinkOrCode,
} from "./memberLink.ts";
import { BearerConnectionProfile } from "./connection/catalog.ts";
import { BearerConnectionTarget } from "./connection/model.ts";
import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { copyLinkBase, shareAddresses } from "./state/copyLinks.ts";

const sourceId = EnvironmentId.make("environment-laptop");
const sharedId = EnvironmentId.make("environment-shared");
const sessionId = AuthSessionId.make("session-link");
const held: PeerLinkSummary = {
  environmentId: sharedId,
  label: "Shared",
  urls: ["https://shared.example"],
  access: "auto",
  linkedAt: DateTime.makeUnsafe("2030-01-01T10:00:00.000Z"),
  expiresAt: DateTime.makeUnsafe("2030-01-31T10:00:00.000Z"),
  lastReachedAt: null,
  lastError: null,
  status: "reachable",
  sessionId,
};
const known = { environmentId: sourceId, label: "Laptop", access: "auto", sessionId } as const;
const standing = (sides: Partial<Parameters<typeof memberLinkStanding>[0]>) =>
  memberLinkStanding({ sourceId, sharedId, held: [held], known: [known], ...sides });

it("calls a link this person's only when both sides have the same live one", () => {
  expect(standing({}).kind).toBe("linked");
  expect(standing({ known: null }).kind).toBe("unknown");
  expect(standing({ held: [], known: [] }).kind).toBe("none");
  // Another person's link, or an older one of theirs, from the same computer.
  const other = { ...known, sessionId: AuthSessionId.make("session-other") };
  expect(standing({ known: [other] })).toEqual({ kind: "unconfirmed", replaces: true });
  // A server that does not say which session its link has leaves it unconfirmed.
  const { sessionId: _, ...unnamed } = held;
  expect(standing({ held: [unnamed] })).toEqual({ kind: "unconfirmed", replaces: true });
  expect(standing({ known: [] })).toEqual({ kind: "unconfirmed", replaces: true });
  expect(standing({ held: [{ ...held, status: "expired" }] })).toEqual({
    kind: "unconfirmed",
    replaces: false,
  });
});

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

it("starts a copied link with a commons' own https address, else with the launcher", () => {
  const base = (commons: boolean | null, urls: ReadonlyArray<string>, linkHost?: string) =>
    copyLinkBase({
      config: commons === null ? null : { environment: { commons } },
      urls,
      linkHost,
    });
  const launcher = "https://links.example/open#";
  expect(base(true, ["https://work.example/"], "links.example")).toBe("https://work.example");
  expect(base(true, ["https://work.example"])).toBe("https://work.example");
  for (const url of ["http://work.example", "https://localhost:3773", "https://127.0.0.1"]) {
    expect(base(true, [url], "links.example")).toBe(launcher);
  }
  expect(base(true, [], "links.example")).toBe(launcher);
  // A personal machine's address stays out of its links, also before it says what it is.
  expect(base(false, ["https://laptop.example"], "links.example")).toBe(launcher);
  expect(base(null, ["https://laptop.example"], "links.example")).toBe(launcher);
  expect(base(false, ["https://laptop.example"])).toBeNull();
});

it("keeps a tailnet address out of a commons' links while it has another", () => {
  const base = (
    saved: string,
    reported: ReadonlyArray<{ readonly kind: string; readonly httpBaseUrl: string }>,
    served?: string,
  ) => {
    const route = { environmentId: sharedId, label: "Work", connectionId: "work" };
    const presentation: EnvironmentPresentation = {
      entry: {
        target: new BearerConnectionTarget(route),
        profile: Option.some(
          new BearerConnectionProfile({ ...route, httpBaseUrl: saved, wsBaseUrl: saved }),
        ),
        enabled: true,
      },
      connection: { phase: "connected", error: null, traceId: null },
      serverConfig: {
        environment: { commons: true, platform: { machine: "server" } },
        directEndpoints: reported,
      } as unknown as ServerConfig,
      refusedRouteIds: [],
    };
    return copyLinkBase({
      config: presentation.serverConfig,
      urls: shareAddresses({
        environmentId: sharedId,
        presentation,
        connect: new Map(),
        served,
      }),
      linkHost: "links.example",
    });
  };
  const tailnet = { kind: "tailnet", httpBaseUrl: "https://machine.tailnet.ts.net" };
  const named = { kind: "tailnet", httpBaseUrl: "https://machine.vpn.example" };
  const open = { kind: "public", httpBaseUrl: "https://other.example" };
  const work = "https://work.example";
  // The address the app connects through comes before the reported ones.
  expect(base(work, [tailnet, named, open])).toBe(work);
  // Connected inside the tailnet, or on a page opened there.
  expect(base(tailnet.httpBaseUrl, [tailnet, open])).toBe(open.httpBaseUrl);
  expect(base(named.httpBaseUrl, [named, open])).toBe(open.httpBaseUrl);
  expect(base("http://127.0.0.1:3773", [open], tailnet.httpBaseUrl)).toBe(open.httpBaseUrl);
  expect(base("http://127.0.0.1:3773", [tailnet, open], work)).toBe(work);
  // With no other https address, the tailnet's is what there is.
  expect(base("http://192.168.1.5:3773", [tailnet])).toBe(tailnet.httpBaseUrl);
});

it("opens a pasted link of its own site only, and takes anything else for a code", () => {
  const own = "https://work.example";
  const read = (value: string) => readLinkOrCode(value, own);
  const thread = `${own}/pair#token=z3t_${"a".repeat(43)}`;
  for (const href of [`${own}/join`, `${own}/threads/env-1/thread-1`, thread]) {
    expect(read(` ${href}\n`)).toEqual({ kind: "link", href });
    expect(read(href.replace("https://", ""))).toEqual({ kind: "link", href });
  }
  expect(read(`z3://pair?pairingUrl=${encodeURIComponent(thread)}`)).toEqual({
    kind: "link",
    href: thread,
  });
  for (const [link, host] of [
    ["https://other.example/pair#token=z3i_secret", "other.example"],
    ["other.example/join", "other.example"],
    ["http://work.example/join", "work.example"],
    ["https://work.example:8443/join", "work.example:8443"],
    ["https://work.example@other.example/join", "other.example"],
    ["https://someone@work.example/join", "work.example"],
  ] as const) {
    expect(read(link)).toEqual({ kind: "other-site", host });
  }
  for (const code of ["ABCD-1234", "z3i_secret"]) {
    expect(read(` ${code} `)).toEqual({ kind: "code", code });
  }
});
