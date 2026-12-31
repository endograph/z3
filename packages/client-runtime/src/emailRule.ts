/** The words for a commons that asks everyone for a confirmed email, for its owner and the others. */
import type { EmailRule, UnconfirmedPerson } from "@t3tools/contracts/multiplayer";
import * as DateTime from "effect/DateTime";
import { type M, msg } from "gt-i18n";

export const CONFIRM_EMAIL = msg("Confirm your email");
export const EMAIL_REQUIRED = msg("This commons lets you in once you confirm your email.");
/** One text for both, since the server does not say which it is to someone it keeps out. */
export const EMAIL_REFUSED = msg(
  "If you already did, its sign-in service may no longer list you. Ask the owner.",
);
export const EMAIL_NOT_CONFIRMED = msg(
  "Could not confirm your email. Use the address you are known by here, or ask the owner.",
);
/** For an app that signs in at a commons too old to know it. A page there needs no return to an app. */
export const EMAIL_APP_NOT_ACCEPTED = msg(
  "The email sign-in of this commons can’t return to this app. Its server may be too old. Use a browser, or ask the owner to update it.",
);
export const EMAIL_NEEDS_DIRECT = msg(
  "Connect to this commons at its own web address to confirm your email. T3 Connect cannot do it.",
);

export const EMAIL_RULE_COPY = {
  title: msg("Require a confirmed email"),
  detail: msg(
    "Only people whose email this commons’s sign-in service lists can come in. It is asked again regularly, so someone taken off that list loses access here.",
  ),
  onTitle: msg("Require a confirmed email from everyone?"),
  onDetail: msg(
    "Whoever the sign-in service no longer lists loses access and their agents stop, but nothing of theirs is deleted. You always stay in. Guest links to threads stop working.",
  ),
  onConfirm: msg("Require it"),
  offTitle: msg("Stop asking for a confirmed email?"),
  offConfirm: msg("Stop asking"),
} as const;

/** The sign-in service of a commons, as the commons describes it. */
export interface SignInService {
  readonly name: string;
  readonly host: string;
  /** The address of a commons that signs people in only there, at the service its owner chose. */
  readonly commons?: string;
}

/** Whose sign-in the browser is about to open. The name proves nothing, so the host is always there. */
export const signInPrompt = ({ name, host, commons }: SignInService, m: M) => ({
  title: commons
    ? m(msg`Sign in to ${{ commons }}`)
    : m(msg`${{ host: name || host }} asks you to confirm your email`),
  detail: commons
    ? m(
        msg`Your browser opens ${{ host }}, the sign-in page the owner of this commons chose. Continue only if you recognize it.`,
      )
    : m(
        msg`Your browser opens ${{ host }}, the sign-in service of this commons. Continue only if you recognize it.`,
      ),
  confirm: m(msg("Continue")),
  cancel: m(msg("Back")),
});

const localTime = (iso: string) => DateTime.toDateUtc(DateTime.makeUnsafe(iso)).toLocaleString();
const names = (people: ReadonlyArray<UnconfirmedPerson>) =>
  people.map(({ name }) => name).join(", ");

/** What to ask the owner before the setting changes. Null when nobody is affected. */
export function emailRuleQuestion(rule: EmailRule, m: M) {
  const people = rule.unconfirmed ?? [];
  if (!rule.required) {
    const affected =
      people.length === 0
        ? null
        : m(
            msg`Not confirmed yet: ${{ names: names(people) }}. They have three days, and are asked when they open the commons.`,
          );
    return {
      title: m(EMAIL_RULE_COPY.onTitle),
      detail: [m(EMAIL_RULE_COPY.onDetail), affected].filter(Boolean).join("\n\n"),
      confirm: m(EMAIL_RULE_COPY.onConfirm),
    };
  }
  const out = people.filter(({ state }) => state !== "due");
  return out.length === 0
    ? null
    : {
        title: m(EMAIL_RULE_COPY.offTitle),
        detail: m(
          msg`These people get in again: ${{ names: names(out) }}. Remove them first if they should stay out.`,
        ),
        confirm: m(EMAIL_RULE_COPY.offConfirm),
      };
}

/** How it stands with someone while the setting is on. */
export function unconfirmedText({ state, until }: UnconfirmedPerson, m: M) {
  if (state === "refused") return m(msg("No access: the sign-in service no longer lists them"));
  if (state === "held") return m(msg("No access until they confirm their email"));
  return until === undefined
    ? m(msg("Has not confirmed an email"))
    : m(msg`Has to confirm their email by ${{ time: localTime(until) }}`);
}

export const confirmByText = (confirmBy: string, m: M) =>
  m(
    msg`This commons asks everyone for a confirmed email. Without one you lose access on ${{ time: localTime(confirmBy) }}.`,
  );
