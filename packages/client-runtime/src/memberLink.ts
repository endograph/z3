import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MemberLink, MemberLinkAccess } from "@t3tools/contracts/multiplayer";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { getPairingTokenFromUrl, setPairingTokenOnUrl } from "@t3tools/shared/remote";
import { parseUrl } from "@t3tools/shared/url";

/** The path the link host answers on. The environment sends browsers on from it to its own page. */
const LINK_HOST_PATH = "/join";
const PAIR_PATH = "/pair";
/** Tells pages which pairing links lead into a shared environment. It grants nothing. */
const SHARED_PARAM = "shared";

/** An ordinary pairing link for someone who will work in the shared environment at `baseUrl`. */
export function memberPairingUrl(baseUrl: string, token: string): string {
  const url = setPairingTokenOnUrl(new URL(PAIR_PATH, baseUrl), token);
  url.hash = `${url.hash}&${SHARED_PARAM}=1`;
  return url.href;
}

export function isMemberPairingUrl(value: string): boolean {
  const url = parseUrl(value.trim());
  return (
    url !== null &&
    getPairingTokenFromUrl(url) !== null &&
    new URLSearchParams(url.hash.slice(1)).get(SHARED_PARAM) === "1"
  );
}

/**
 * The public link host opens the phone app when its links are tapped, and serves nothing else. It
 * stands for one environment; without both hosts every link stays as it is.
 */
export function memberLinkHosts(linkHost?: string, sharedHost?: string) {
  const move = (value: string, from: string | undefined, to: string | undefined, path: string) => {
    if (!linkHost || !sharedHost) return value;
    const url = parseUrl(value.trim());
    if (url === null || url.origin !== `https://${from}`) return value;
    if (![LINK_HOST_PATH, PAIR_PATH].includes(url.pathname.replace(/\/$/, ""))) return value;
    return getPairingTokenFromUrl(url) === null ? value : `https://${to}${path}${url.hash}`;
  };
  return {
    /** The link to send. */
    forSharing: (value: string) => move(value, sharedHost, linkHost, LINK_HOST_PATH),
    /** The environment's own address, from a link someone was sent. */
    forServer: (value: string) =>
      move(move(value, linkHost, sharedHost, PAIR_PATH), sharedHost, sharedHost, PAIR_PATH),
  };
}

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
