import {
  destinationPath,
  type LinkDestination,
  parseDestinationPath,
} from "@t3tools/shared/destinationLinks";

/**
 * Where a signed-out visitor was going, kept through sign-in and the trip to its service. It
 * names a thread, an environment or a page of this app, and is checked again when read back.
 */
const STORAGE_KEY = "z3:sign-in-destination";
/** Opens `/pair` with its form for a code, where it would offer to sign in. */
export const PAIR_WITH_CODE = "?use=code";
/** Each part starts with a letter or digit, so it can never name another site. */
const PAGE = /^(?:\/\w[\w.~:@%-]*)+$/;

export function holdSignInDestination(destination: LinkDestination | null): void {
  try {
    if (destination === null) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, destinationPath(destination));
  } catch {}
}

/** For someone who has to sign in again: also a page that no link leads to, such as Settings. */
export function holdSignInPage(path: string): void {
  const destination = parseDestinationPath(path);
  holdSignInDestination(destination);
  if (destination !== null || !PAGE.test(path)) return;
  try {
    sessionStorage.setItem(STORAGE_KEY, path);
  } catch {}
}

export function readSignInDestination(): LinkDestination | null {
  try {
    return parseDestinationPath(sessionStorage.getItem(STORAGE_KEY) ?? "");
  } catch {
    return null;
  }
}

/** Uses it up. */
export function takeSignInDestination(): LinkDestination | null {
  const destination = readSignInDestination();
  holdSignInDestination(null);
  return destination;
}

/** The path to open after signing in. */
export function takeSignInPath(): string {
  let held = "";
  try {
    held = sessionStorage.getItem(STORAGE_KEY) ?? "";
  } catch {}
  holdSignInDestination(null);
  const destination = parseDestinationPath(held);
  if (destination !== null) return destinationPath(destination);
  return PAGE.test(held) ? held : "/";
}
