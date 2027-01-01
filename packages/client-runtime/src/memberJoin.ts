import { isThreadInviteToken } from "@t3tools/shared/remote";
import * as Schema from "effect/Schema";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { type M, msg } from "gt-i18n";
import { ConnectionBlockedError, ConnectionTransientError } from "./connection/model.ts";
import { isSignInLink } from "./memberPeople.ts";
import { SIGN_IN_FAILURES, signInFailure } from "./ownSignIn.ts";

export const commonsThreadScope = (name: string) => msg`Only threads in the ${{ name }} commons`;

export const COMMONS_LINK_NOTE = msg(
  "Links go into this commons only. Threads here can’t mention or follow outside threads, or move to another environment.",
);

/** Said to someone who is in a commons already. */
export const COMMONS_NOTE = msg("Everyone here can see and change everything.");

/** Said to someone who is about to let others in. */
export const COMMONS_INVITE_NOTE = msg(
  "Everyone here can see and change everything, and use the logins saved here, such as GitHub.",
);

/** Said to someone who is about to join. */
export const COMMONS_JOIN_NOTE = msg(
  "Everyone here can see and change everything, and use the logins saved here, such as GitHub. You sign in to your own coding agents, but whoever runs this machine can use those logins too. Join only if you trust them.",
);

const INVITED = msg("You’re invited to work here with other people and their AI agents.");
const INVITED_BY_EMAIL = msg(
  "You’re invited to work here with other people and their AI agents. Sign in with the email address you were invited with.",
);
const ONE_DEVICE = msg("This link lets in one device, once.");

/** What the link into a commons with this code is for. */
export function joinIntro(
  code: string,
  { emailSignIn, ownSignIn }: Pick<ExecutionEnvironmentDescriptor, "emailSignIn" | "ownSignIn">,
  m: M,
): string {
  const needsEmail = (emailSignIn || ownSignIn) && isPersonalInvitation(code);
  return [needsEmail ? INVITED_BY_EMAIL : INVITED, ...(isSignInLink(code) ? [] : [ONE_DEVICE])]
    .map((text) => m(text))
    .join(" ");
}

/** Said to someone who is in a commons and has no threads of their own there yet. */
export const youAreIn = (commons: string) => msg`You’re in ${{ name: commons }}`;

/** Said where someone links their own server to a commons, and where they add a project's servers. */
export const PERSONAL_TOOLS_NOTE = msg(
  "Hosted MCP servers you add to a project on your own server also work in all your threads for the same project in a commons you linked. Your sign-ins stay on your server, but everyone in the commons can read what the tools return. Someone who controls the commons's machine could also use the tools until you unlink your computer.",
);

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
const enrollmentRefusal = (code: string) =>
  isThreadInviteToken(code)
    ? THREAD_INVITE_NOT_VERIFIED
    : isPersonalInvitation(code)
      ? JOIN_NOT_VERIFIED
      : SIGN_IN_FAILURES.link_invalid;

const LINK_FOR_OTHER_EMAIL = msg(
  "This link is for another email. Use that one, or ask the owner for a link of your own.",
);

/** What to tell someone whom an enrollment code did not let in. */
export function enrollmentFailure(error: unknown, code: string, linksWork = false): string {
  const failure = signInFailure(error, linksWork) ?? enrollmentRefusal(code);
  return failure === SIGN_IN_FAILURES.other_person && !isSignInLink(code)
    ? LINK_FOR_OTHER_EMAIL
    : failure;
}

/** What can help after a failed join: another email, only another link, or the same again. */
export type JoinRemedy = "other-email" | "other-link" | "retry";

/** Takes the words from above, or the error of a connection that carries them. */
export function joinRemedy(failure: unknown): JoinRemedy {
  const words = isBlocked(failure) ? (joinFailure(failure) ?? failure.i18nMessage?.[0]) : failure;
  switch (words) {
    case SIGN_IN_FAILURES.link_invalid:
      return "other-link";
    case SIGN_IN_FAILURES.not_invited:
    case SIGN_IN_FAILURES.other_person:
    case LINK_FOR_OTHER_EMAIL:
      return "other-email";
    default:
      return "retry";
  }
}

/** On the button that starts the sign-in again with another one. */
export const TRY_ANOTHER_EMAIL = msg("Try another email");

const isBlocked = Schema.is(ConnectionBlockedError);
const isTransient = Schema.is(ConnectionTransientError);

/** What to tell someone whose join failed, or null when the error's own words say more. */
export function joinFailure(error: unknown): string | null {
  if (isBlocked(error)) {
    return error.reason === "authentication" && error.failureCause === undefined
      ? SIGN_IN_FAILURES.link_invalid
      : null;
  }
  return isTransient(error) && error.reason !== "approval-pending" ? JOIN_UNREACHABLE : null;
}
