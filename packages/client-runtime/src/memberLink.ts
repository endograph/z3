import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MemberLink, MemberLinkAccess } from "@t3tools/contracts/multiplayer";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import {
  COMMONS_LINK_PATH,
  getPairingTokenFromUrl,
  isCommonsSignInUrl,
  isMarkedCommonsLink,
  isThreadInviteToken,
  markCommonsLink,
  readPairingAppLink,
  setPairingTokenOnUrl,
} from "@t3tools/shared/remote";
import { parseUrl } from "@t3tools/shared/url";

const PAIR_PATH = "/pair";

/** An ordinary pairing link for someone who will work in the commons at `baseUrl`. */
export function memberPairingUrl(baseUrl: string, token: string): string {
  if (token === "" || token.startsWith("z3m_")) {
    return new URL(COMMONS_LINK_PATH, baseUrl).href;
  }
  return markCommonsLink(setPairingTokenOnUrl(new URL(PAIR_PATH, baseUrl), token)).href;
}

export function isMemberPairingUrl(value: string): boolean {
  const url = parseUrl(value.trim());
  if (url === null) return false;
  return (
    isCommonsSignInUrl(url) || (getPairingTokenFromUrl(url) !== null && isMarkedCommonsLink(url))
  );
}

/** A link that lets one invited person read one thread. */
export function isThreadInviteUrl(value: string): boolean {
  const url = parseUrl(value.trim());
  return url !== null && isThreadInviteToken(getPairingTokenFromUrl(url) ?? "");
}

/** A link that names a person's way in, which an app asks about first instead of pairing. */
const isInvitationUrl = (value: string) => isMemberPairingUrl(value) || isThreadInviteUrl(value);

/**
 * An invitation's `/join` address may only send people on to the commons' own `/join`. Follows that
 * one step, so the person can be shown the commons before their code goes to it. `readRedirect` gets
 * the address without the code. Any other answer leaves the link as it is.
 */
export async function followJoinLink(
  value: string,
  readRedirect: (joinUrl: string) => Promise<string | null>,
): Promise<string> {
  const link = parseUrl(value.trim());
  if (link === null || !isJoinAddress(link) || !isInvitationUrl(value)) return value;
  const address = link.origin + COMMONS_LINK_PATH;
  const location = await readRedirect(address).catch(() => null);
  const target = location === null ? null : parseUrl(location);
  if (target === null || !isJoinAddress(target) || target.origin === link.origin) return value;
  return target.origin + COMMONS_LINK_PATH + link.hash;
}

/**
 * What someone typed or pasted where this site asks for a link or code. A link of this site is
 * there to open, and one of any other must neither be opened nor sent, as it can hold a secret.
 */
export function readLinkOrCode(
  value: string,
  ownOrigin: string,
):
  | { readonly kind: "code"; readonly code: string }
  | { readonly kind: "link"; readonly href: string }
  | { readonly kind: "other-site"; readonly host: string } {
  const text = value.trim();
  // Codes have neither, and a link may have lost its scheme on the way.
  const isBare = /^(?:[\w-]+\.)+[\w-]+(?::\d+)?[/?#]|^[\w.-]+:\d+[/?#]/u.test(text);
  if (!isBare && !text.includes("://")) return { kind: "code", code: text };
  const link = readPairingAppLink(text) ?? text;
  const url = parseUrl(isBare ? `${new URL(ownOrigin).protocol}//${link}` : link);
  return url?.origin === ownOrigin && url.username === "" && url.password === ""
    ? { kind: "link", href: url.href }
    : { kind: "other-site", host: url?.host ?? "" };
}

const isJoinAddress = (url: URL) =>
  url.protocol === "https:" &&
  url.username === "" &&
  url.password === "" &&
  url.pathname.replace(/\/$/, "") === COMMONS_LINK_PATH;

/**
 * The public link host opens the phone app when its links are tapped, and serves nothing else. It
 * stands for one environment; without both hosts every link stays as it is.
 */
export function memberLinkHosts(linkHost?: string, sharedHost?: string) {
  const move = (value: string, from: string | undefined, to: string | undefined, path: string) => {
    if (!linkHost || !sharedHost) return value;
    const url = parseUrl(value.trim());
    if (url === null || url.origin !== `https://${from}`) return value;
    const normalizedPath = url.pathname.replace(/\/$/, "");
    if (![COMMONS_LINK_PATH, PAIR_PATH].includes(normalizedPath)) return value;
    if (getPairingTokenFromUrl(url) === null) {
      return normalizedPath === COMMONS_LINK_PATH ? `https://${to}${COMMONS_LINK_PATH}` : value;
    }
    return `https://${to}${path}${url.hash}`;
  };
  const forServer = (value: string) =>
    move(move(value, linkHost, sharedHost, PAIR_PATH), sharedHost, sharedHost, PAIR_PATH);
  return {
    /** The link to send. */
    forSharing: (value: string) => move(value, sharedHost, linkHost, COMMONS_LINK_PATH),
    /** The environment's own address, from a link someone was sent. */
    forServer,
    /**
     * The same for a link into a commons or to a thread, also inside an app link, or null for any
     * other link.
     */
    invitation: (value: string): string | null => {
      const pairingUrl = forServer(readPairingAppLink(value) ?? value);
      return isInvitationUrl(pairingUrl) ? pairingUrl : null;
    },
  };
}

/** Whether agents in one of a person's own environments can start work in a commons. */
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
  /** The links the commons has for them; null until it has said. */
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
