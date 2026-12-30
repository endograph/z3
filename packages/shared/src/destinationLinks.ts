import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { DEFAULT_HOSTED_APP_URL } from "./connectAuth.ts";
import { parseUrl } from "./url.ts";

/** What a plain link names. It holds no secret and grants nothing. */
export type LinkDestination =
  | {
      readonly kind: "thread";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }
  | { readonly kind: "environment"; readonly environmentId: EnvironmentId };

// The launcher page accepts exactly these ids, so links that open through it hold nothing else.
const ESCAPED_ID = "(?:[A-Za-z0-9_-]|%[0-9A-F]{2}){1,600}";
const DESTINATION = new RegExp(
  `^/(?:threads/(${ESCAPED_ID})/(${ESCAPED_ID})|environments/(${ESCAPED_ID}))$`,
);
const LAUNCHER = "https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?/open#";
const LAUNCHER_LINK = new RegExp(`^${LAUNCHER}(/.*)$`);
/** Source of a pattern for a launcher link to a thread, on whichever host serves the launcher. */
export const LAUNCHER_THREAD_LINK = `${LAUNCHER}/threads/${ESCAPED_ID}/${ESCAPED_ID}`;

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);
const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);

// Escapes even URL-safe punctuation, so a sentence's closing period never reads as part of an id.
export const hostedSegment = (id: string) =>
  encodeURIComponent(id).replace(
    /[.!~*'()]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** The route every client and the launcher share. Its ids are escaped once. */
export const destinationPath = (destination: LinkDestination): string =>
  destination.kind === "thread"
    ? `/threads/${hostedSegment(destination.environmentId)}/${hostedSegment(destination.threadId)}`
    : `/environments/${hostedSegment(destination.environmentId)}`;

function decodeId(segment: string): string | null {
  try {
    const id = decodeURIComponent(segment);
    // A router or URL parser would read these as steps through the path.
    return id === "." || id === ".." ? null : id;
  } catch {
    return null;
  }
}

/** Reads only what `destinationPath` writes: no query, fragment or further path. */
export function parseDestinationPath(path: string): LinkDestination | null {
  const match = DESTINATION.exec(path);
  if (match === null) return null;
  const environmentId = Option.getOrNull(decodeEnvironmentId(decodeId(match[1] ?? match[3]!)));
  if (environmentId === null) return null;
  if (match[2] === undefined) return { kind: "environment", environmentId };
  const threadId = Option.getOrNull(decodeThreadId(decodeId(match[2])));
  return threadId === null ? null : { kind: "thread", environmentId, threadId };
}

/** What comes before a destination's path in a link through the launcher page on `linkHost`. */
export const launcherLinkBase = (linkHost: string): string => `https://${linkHost}/open#`;

/** The fragment names only ids, so a launcher on any host is read alike. */
export function parseLauncherLink(href: string): LinkDestination | null {
  const path = LAUNCHER_LINK.exec(href)?.[1];
  return path === undefined ? null : parseDestinationPath(path);
}

/** Reads a launcher link, or a link on one of `origins`, which serve the app. */
export function parseWebDestinationLink(
  href: string,
  origins: ReadonlyArray<string>,
): LinkDestination | null {
  const launched = parseLauncherLink(href);
  if (launched !== null) return launched;
  const url = parseUrl(href);
  if (url === null || !/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  // `href` tells an empty query or fragment from none.
  return origins.some((origin) => parseUrl(origin)?.origin === url.origin) &&
    url.href === `${url.origin}${url.pathname}`
    ? parseDestinationPath(url.pathname)
    : null;
}

/** Like `parseWebDestinationLink`, but takes a launcher link too only from one of `origins`. */
export function parseOwnDestinationLink(
  href: string,
  origins: ReadonlyArray<string>,
): LinkDestination | null {
  const origin = parseUrl(href)?.origin;
  return origins.some((known) => parseUrl(known)?.origin === origin)
    ? parseWebDestinationLink(href, origins)
    : null;
}

export const destinationDeepLink = (destination: LinkDestination, scheme = "z3"): string =>
  `${scheme}:/${destinationPath(destination)}`;

/**
 * The link a person copies. `base` comes from `copyLinkBase`; without one, a thread opens through
 * the hosted app and an environment, which has no page there, in the installed app.
 */
export function destinationLink(
  destination: LinkDestination,
  base: string | null,
  hostedAppUrl: string = DEFAULT_HOSTED_APP_URL,
): string {
  if (base !== null) return base + destinationPath(destination);
  return destination.kind === "thread"
    ? new URL(destinationPath(destination), hostedAppUrl).toString()
    : destinationDeepLink(destination);
}
