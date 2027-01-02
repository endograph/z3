/** The words for signing in to a commons, or a shared thread, with an email. */
import * as Schema from "effect/Schema";
import { type M, msg } from "gt-i18n";

import {
  MemberEnrollmentError,
  type SignInFailure,
  type SignInService,
} from "./memberEnrollment.ts";

export const SIGN_IN_AGAIN = msg("Sign in again");
/** Next to it, where it is not the only way in. */
export const USE_LINK_OR_CODE = msg("Use a link or code");
export const USE_ANOTHER_LINK_OR_CODE = msg("Use another link or code");
/** An environment's status once the session has ended, in place of one about the connection. */
export const SIGNED_OUT = msg({ context: "connection status" })`Signed out`;
export const SIGN_IN_ENDED = msg("Your sign-in has ended. Nothing is lost.");
export const SIGN_IN_REQUIRED = msg("Your sign-in to this commons has ended. Sign in again.");
export const SIGN_IN_OR_LINK_REQUIRED = msg(
  "Your access on this device has ended. Sign in again with your email, or use a new link or code.",
);
export const SIGN_IN_NEEDS_DIRECT = msg(
  "Connect to this commons at its own web address to sign in again.",
);

/** Whose sign-in the browser is about to open. The host is always there, as it decides who they are. */
export const signInPrompt = ({ host, commons, isAgain }: SignInService, m: M) => ({
  title: isAgain ? m(msg("Sign in once more")) : m(msg`Sign in to ${{ commons }}`),
  detail: [
    isAgain
      ? m(msg`${{ commons }} also needs this device’s key, which goes along this time.`)
      : null,
    m(
      msg`Your browser opens ${{ host }}, where you confirm your email. Continue only if you recognize that address.`,
    ),
  ]
    .filter(Boolean)
    .join(" "),
  confirm: m(msg("Continue")),
  cancel: m(msg("Back")),
});

/** Why a sign-in did not work, and what to do about it. */
export const SIGN_IN_FAILURES: Readonly<Record<SignInFailure, string>> = {
  not_invited: msg(
    "That email has no invitation here. Use the one you were invited with, or ask the owner to add this one.",
  ),
  key_required: msg(
    "You also need your key here, and this device does not have it. Sign in on a device that has it, or ask the owner.",
  ),
  link_invalid: msg("This invitation no longer works. Ask the person who sent it for a new one."),
  // Without a link it is the key of the device that says so.
  other_person: msg("This device belongs to someone else here. Use their email, or ask the owner."),
  email_missing: msg(
    "The sign-in service gave no usable email for you. Ask the owner to set that up.",
  ),
  email_unverified: msg(
    "The sign-in service has not verified your email. Verify it there, or ask the owner, then try again.",
  ),
  expired: msg("The sign-in took too long or was already used. Try again."),
  unavailable: msg(
    "The sign-in service did not answer as it should. Try again later, or tell the owner.",
  ),
  wrong_address: msg(
    "Signing in with an email works only at an https address of this commons itself. Ask the owner for it.",
  ),
  invalid: msg("The sign-in did not work. Try again."),
  declined: msg("The sign-in service did not let you in. Try again, or ask the owner."),
  not_finished: msg("The sign-in was not finished. Try again."),
  unreachable: msg("Could not reach the commons. Check your connection and try again."),
  outdated: msg(
    "Signing in with an email needs a newer version there. Ask the owner to update it, then try again.",
  ),
  no_service: msg(
    "You need to sign in with your email, but that is not set up here. Ask the owner.",
  ),
};
/** Where a link or code lets people in without an email. */
const WITH_LINKS: Partial<typeof SIGN_IN_FAILURES> = {
  unavailable: msg(
    "The sign-in service did not answer as it should. Try again later, or ask for a link or code, which works without it.",
  ),
};

const isEnrollmentError = Schema.is(MemberEnrollmentError);
/** What to tell someone after a failed sign-in. Null where that did not get as far as their email. */
export const signInFailure = (error: unknown, linksWork = false): string | null =>
  isEnrollmentError(error) && error.reason !== undefined
    ? ((linksWork ? WITH_LINKS[error.reason] : undefined) ?? SIGN_IN_FAILURES[error.reason])
    : null;

/** Asked of someone whose computer's link rests until they sign in to the commons themselves. */
export const signInToAgain = (commons: string, m: M) => m(msg`Sign in to ${{ commons }} again`);
export const LINK_RESUMES = msg(
  "Your sign-in there has ended. Once you sign in on any device, this goes on by itself.",
);

/** In place of what an ordinary commons says about its links and devices. */
export const SIGN_IN_WITH_INVITED_EMAIL = msg("Sign in there with the invited email.");
export const SIGNED_OUT_DEVICE = msg("It stays out until someone signs in on it again.");

/** Said by an app that cannot see its browser window being closed. */
export const signInWaiting = (m: M) => ({
  title: m(msg("Finish signing in in your browser")),
  detail: m(msg("This goes on by itself once you are done there.")),
  confirm: m(msg("Open the browser again")),
  cancel: m(msg("Cancel")),
});
