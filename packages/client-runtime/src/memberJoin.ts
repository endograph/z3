import { isThreadInviteToken } from "@t3tools/shared/remote";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { ConnectionBlockedError, ConnectionTransientError } from "./connection/model.ts";
import { isSignInLink } from "./memberPeople.ts";

export const commonsThreadScope = (name: string) => msg`Only threads in the ${{ name }} commons`;

export const COMMONS_LINK_NOTE = msg(
  "Links go into this commons only. Threads here can’t mention or follow outside threads, or move to another environment.",
);

/** Said wherever someone lets a person into a commons, or is let in. */
export const COMMONS_NOTE = msg(
  "A commons is a separate machine you share with people who were invited. Everyone in it can see and change everything there. Each person signs in to their own coding agents. All other logins saved there, such as GitHub, are for everyone.",
);

/** Said to someone about to join, next to the address. */
export const COMMONS_TRUST = msg(
  "Whoever runs this commons’s machine can see what you do there and use the logins you save on it. Join only if you trust them.",
);

/** Said where someone links their own server to a commons, and where they add a project's servers. */
export const PERSONAL_TOOLS_NOTE = msg(
  "Hosted MCP servers you add to a project on your own server also work in all your threads for the same project in a commons you linked. Your sign-ins stay on your server, but everyone in the commons can read what the tools return. Someone who controls the commons's machine could also use the tools until you unlink your computer.",
);

export const JOIN_LINK_SPENT = msg("This link was already used or has expired. Ask for a new one.");
export const JOIN_UNREACHABLE = msg(
  "Could not reach the commons. Check your connection, or open the link in a browser.",
);
const JOIN_NOT_VERIFIED = msg(
  "Could not verify your invitation. Check the email and public key with the owner.",
);

const THREAD_INVITE_NOT_VERIFIED = msg(
  "Could not verify your invitation. Sign in with the email it was made for, or ask for a new link.",
);

/** Whether a link lets in only someone whose email or public key the owner gave. */
export const isPersonalInvitation = (code: string) => isSignInLink(code) || code.startsWith("z3e_");

/** Why an environment turned down an enrollment code. It never says which part was wrong. */
export const enrollmentRefusal = (code: string) =>
  isThreadInviteToken(code)
    ? THREAD_INVITE_NOT_VERIFIED
    : isPersonalInvitation(code)
      ? JOIN_NOT_VERIFIED
      : JOIN_LINK_SPENT;

const isBlocked = Schema.is(ConnectionBlockedError);
const isTransient = Schema.is(ConnectionTransientError);

/** What to tell someone whose join failed, or null when the error's own words say more. */
export function joinFailure(error: unknown): string | null {
  if (isBlocked(error)) {
    return error.reason === "authentication" && error.failureCause === undefined
      ? JOIN_LINK_SPENT
      : null;
  }
  return isTransient(error) && error.reason !== "approval-pending" ? JOIN_UNREACHABLE : null;
}
