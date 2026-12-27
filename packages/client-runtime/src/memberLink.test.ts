import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { memberLinkStanding } from "./memberLink.ts";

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
