import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  JOIN_ROUTE,
  type JoinRequest,
  JoinResponse,
  type MemberLink,
  type MemberLinkAccess,
} from "@t3tools/contracts/multiplayer";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { getPairingTokenFromUrl, setPairingTokenOnUrl } from "@t3tools/shared/remote";
import { parseUrl } from "@t3tools/shared/url";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

/** The page an invitation opens, on the environment it is for. */
export const JOIN_PAGE = "/join";

export interface Invitation {
  /** The address the inviter gave, which is also where this device connects. */
  readonly origin: string;
  readonly token: string;
}

export function readInvitationUrl(value: string): Invitation | null {
  const url = parseUrl(value.trim());
  if (url === null || !/^https?:$/.test(url.protocol)) return null;
  if (url.pathname.replace(/\/$/, "") !== JOIN_PAGE) return null;
  const token = getPairingTokenFromUrl(url);
  return token === null ? null : { origin: url.origin, token };
}

/** The public link host serves no API. Only its paired HTTPS environment can use the alias. */
export function invitationLinks(joinHost?: string, sharedHost?: string) {
  const enabled = Boolean(joinHost && sharedHost);
  const linkOrigin = `https://${joinHost}`;
  const serverOrigin = `https://${sharedHost}`;
  function read(value: string) {
    const invitation = readInvitationUrl(value);
    return enabled && invitation?.origin === linkOrigin
      ? { origin: serverOrigin, token: invitation.token }
      : invitation;
  }
  function forSharing(value: string) {
    const invitation = readInvitationUrl(value);
    return enabled && invitation?.origin === serverOrigin
      ? setPairingTokenOnUrl(new URL(JOIN_PAGE, linkOrigin), invitation.token).href
      : value;
  }
  function forNavigation(value: string) {
    if (!enabled || !value.startsWith("https://")) return value;
    const invitation = read(value);
    return invitation?.origin === serverOrigin ? invitationAppLink(invitation) : value;
  }
  return { read, forSharing, forNavigation };
}

export function invitationAppLink(invitation: Invitation) {
  const url = setPairingTokenOnUrl(new URL(JOIN_PAGE, invitation.origin), invitation.token);
  return `z3://join?invitation=${encodeURIComponent(url.href)}`;
}

const JOIN_TIMEOUT = "20 seconds";

export const requestJoin = Effect.fn("clientRuntime.requestJoin")(function* (
  origin: string,
  request: JoinRequest,
) {
  const body = yield* HttpClientRequest.post(new URL(JOIN_ROUTE, origin)).pipe(
    HttpClientRequest.bodyJson(request),
  );
  const response = yield* HttpClient.execute(body);
  return yield* HttpClientResponse.schemaBodyJson(JoinResponse)(response);
}, Effect.timeout(JOIN_TIMEOUT));

/** Whether agents in one of a person's own environments can start work in a shared one. */
export type MemberLinkStanding =
  /** One side has not answered yet, so linking could replace a link that works. */
  | { readonly kind: "unknown" }
  | { readonly kind: "none" }
  /** Both sides have the same link. Whether it answers right now is `link.status`. */
  | { readonly kind: "linked"; readonly link: PeerLinkSummary }
  /** One side has a link the other does not know as this person's. */
  | { readonly kind: "unconfirmed"; readonly replaces: boolean };

export function memberLinkStanding(input: {
  readonly sourceId: EnvironmentId;
  readonly sharedId: EnvironmentId;
  /** The links their own environment holds; null until it has listed them. */
  readonly held: ReadonlyArray<PeerLinkSummary> | null;
  /** The links the shared environment has for them; null until it has said. */
  readonly known: ReadonlyArray<MemberLink> | null;
}): MemberLinkStanding {
  if (input.held === null || input.known === null) return { kind: "unknown" };
  const held = input.held.find(
    (link) => link.environmentId === input.sharedId && link.status !== "expired",
  );
  const known = input.known.filter((link) => link.environmentId === input.sourceId);
  if (held === undefined) {
    return known.length === 0 ? { kind: "none" } : { kind: "unconfirmed", replaces: false };
  }
  // The held one may be someone else's, or one that a newer link of this person replaced.
  return known.some((link) => link.sessionId === held.sessionId)
    ? { kind: "linked", link: held }
    : { kind: "unconfirmed", replaces: true };
}

export const MEMBER_LINK_DEFAULT_ACCESS: MemberLinkAccess = "approval-required";
