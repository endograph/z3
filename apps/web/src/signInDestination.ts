import {
  destinationPath,
  type LinkDestination,
  parseDestinationPath,
} from "@t3tools/shared/destinationLinks";

/**
 * Where a signed-out visitor was going, kept through sign-in and the trip to confirm an email. It
 * can only name a thread or environment here: what is stored is read back as ids, never as a URL.
 */
const STORAGE_KEY = "z3:sign-in-destination";

export function holdSignInDestination(destination: LinkDestination | null): void {
  try {
    if (destination === null) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, destinationPath(destination));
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
  const destination = takeSignInDestination();
  return destination === null ? "/" : destinationPath(destination);
}
