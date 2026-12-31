/** The words for a commons where people sign in at the service its owner chose. */
import * as Schema from "effect/Schema";
import { type M, msg } from "gt-i18n";

import { MemberEnrollmentError, type SignInFailure } from "./memberEnrollment.ts";

export const SIGN_IN_AGAIN = msg("Sign in again");
export const SIGN_IN_REQUIRED = msg("Your sign-in to this commons has ended. Sign in again.");
export const SIGN_IN_NEEDS_DIRECT = msg(
  "Connect to this commons at its own web address to sign in again.",
);

/** Why a sign-in did not work, and what to do about it. */
export const SIGN_IN_FAILURES: Readonly<Record<SignInFailure, string>> = {
  not_invited: msg(
    "Nobody invited you with the email of this account. Ask the owner to invite it, or sign in with another account.",
  ),
  email_missing: msg(
    "The sign-in service gave no usable email for you. Ask the owner of this commons to set it up.",
  ),
  email_unverified: msg(
    "The sign-in service has not verified your email. Verify it there, or ask the owner, then try again.",
  ),
  expired: msg("The sign-in took too long or was already used. Try again."),
  unavailable: msg(
    "The sign-in service of this commons did not answer as it should. Try again later, or tell the owner.",
  ),
  wrong_address: msg(
    "This commons signs people in only at its own web address or in the app. Open its join link in a browser tab, or add it in the app.",
  ),
  invalid: msg("The sign-in did not work. Try again."),
  declined: msg(
    "The sign-in service did not let you in. Try again, or ask the owner of this commons.",
  ),
  not_finished: msg("The sign-in was not finished. Try again."),
  unreachable: msg("Could not reach the commons. Check your connection and try again."),
};

/** Asked of someone whose computer's link rests until they sign in to the commons themselves. */
export const signInToAgain = (commons: string, m: M) => m(msg`Sign in to ${{ commons }} again`);
export const LINK_RESUMES = msg(
  "Your sign-in there has ended. Once you sign in on any device, this goes on by itself.",
);

/** In place of what an ordinary commons says about its links and devices. */
export const SIGN_IN_WITH_INVITED_EMAIL = msg("Sign in there with the invited email.");
export const SIGNED_OUT_DEVICE = msg("It stays out until someone signs in on it again.");

const isEnrollmentError = Schema.is(MemberEnrollmentError);
/** What to tell someone after a failed sign-in. Null when it was not one at their own service. */
export const signInFailure = (error: unknown): string | null =>
  isEnrollmentError(error) && error.reason !== undefined && error.reason !== "app_not_accepted"
    ? SIGN_IN_FAILURES[error.reason]
    : null;

/** Said by an app that cannot see its browser window being closed. */
export const signInWaiting = (m: M) => ({
  title: m(msg("Finish signing in in your browser")),
  detail: m(msg("This goes on by itself once you are done there.")),
  confirm: m(msg("Open the browser again")),
  cancel: m(msg("Cancel")),
});
