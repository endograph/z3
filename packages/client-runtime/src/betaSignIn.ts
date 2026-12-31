/**
 * What the sign-in screens of the private beta share: their words, their state, and the links that
 * wait behind them. Temporary, like `betaPass.ts`: delete both and follow the compile errors.
 */
import { type MultiplayerPeople, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { msg } from "gt-i18n";

import type { BetaPass, BetaPassStatus } from "./betaPass.ts";
import type { PreparedConnection } from "./connection/model.ts";

export const BETA_COPY = {
  title: msg("Sign in to Z3"),
  intro: msg("Z3 is in private beta. Sign in with the email you were invited with."),
  signIn: msg("Continue with email"),
  signInAgain: msg("Open the browser again"),
  finishing: msg("Signing in…"),
  waiting: msg(
    "Finish in your browser. If no code arrives, check the address you typed or ask the person who invited you.",
  ),
  openCode: msg("Enter a review code"),
  code: msg("Review code"),
  submitCode: msg("Continue"),
  back: msg("Back"),
  account: msg("Z3 beta"),
  signedIn: msg("Signed in"),
  reviewer: msg("Review code"),
  signOut: msg("Sign out"),
  signOutTitle: msg("Sign out of the Z3 beta?"),
  signOutDetail: msg("Z3 on this device stays closed until you sign in again. Nothing is deleted."),
  ownerTitle: msg("Are your linked computers refused?"),
  ownerDetail: msg(
    "They use the Z3 beta sign-in of a device that joined as you. This one may have been paired another way. Joining again as you fixes it.",
  ),
  ownerJoin: msg("Join again"),
} as const;

/**
 * An owner's device that was paired with a plain code counts only for itself in the beta, so a
 * computer they link is refused, even the first one. A session does not say how it was paired, so
 * every signed-in owner is asked, in a commons old enough to want a pass. Their own device link then replaces the session with one that is
 * them.
 */
export const mayNeedOwnerJoin = (
  status: BetaPassStatus,
  people: MultiplayerPeople,
  connection: Pick<PreparedConnection, "descriptor">,
) =>
  // Newer servers ask nobody for a pass, and always send this unless people sign in another way.
  people.emailRule === undefined &&
  connection.descriptor?.ownSignIn !== true &&
  status === "signed-in" &&
  people.shared &&
  people.me === OWNER_MEMBER_ID &&
  people.canManage;

/** Where that device link opens. Null over T3 Connect or SSH, whose addresses do not last. */
export const ownerJoinAddress = (connection: PreparedConnection | undefined) =>
  connection?.target._tag === "BearerConnectionTarget" ? connection.httpBaseUrl : null;

const NOT_STARTED = msg("Could not open the sign-in. Check your connection and try again.");
const NOT_FINISHED = msg("The sign-in did not finish. Try again.");
const CODE_REFUSED = msg("This code did not work.");
const CODE_NOT_CHECKED = msg("Could not check the code. Check your connection and try again.");

export interface BetaSignInView {
  readonly status: BetaPassStatus;
  /** `wait` is the moment before this device's sign-in is read. */
  readonly screen: "open" | "wait" | "sign-in";
  readonly step: "start" | "busy" | "browser" | "finishing";
  /** Ready for `useMessages`. */
  readonly failure: string | null;
}

export type BetaSignIn = ReturnType<typeof makeBetaSignIn>;

export function makeBetaSignIn(
  pass: BetaPass,
  options: {
    /** Whether `open` settles only once the browser is closed. */
    readonly browserReturns?: boolean;
  } = {},
) {
  let unreadable = false;
  let accepted: { readonly url: string; readonly done: Promise<void> } | undefined;
  const listeners = new Set<() => void>();
  const build = (step: BetaSignInView["step"], failure: string | null): BetaSignInView => {
    const status = pass.status();
    const screen =
      status === "signed-out" || (status === "loading" && unreadable)
        ? "sign-in"
        : status === "loading"
          ? "wait"
          : "open";
    return { status, screen, step, failure };
  };
  let view = build("start", null);
  const show = (step: BetaSignInView["step"], failure: string | null = null) => {
    view = build(step, failure);
    for (const listener of listeners) listener();
  };
  pass.subscribe(() => show(view.step === "browser" ? "start" : view.step));

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };

  return {
    view: () => view,
    subscribe,
    start: () => {
      const stop = pass.start();
      // A device that cannot read its sign-in shows the screen, which tries again, not a blank app.
      void pass.refresh().then(() => {
        unreadable = pass.status() === "loading";
        if (unreadable) show("start");
      });
      return stop;
    },
    signIn: async () => {
      show("busy");
      const started = await pass.signIn();
      if (view.step !== "busy") return;
      show(started && !options.browserReturns ? "browser" : "start", started ? null : NOT_STARTED);
    },
    enterCode: async (code: string) => {
      show("finishing");
      const result = await pass.enterCode(code);
      show(
        "start",
        result === "signed-in" ? null : result === "refused" ? CODE_REFUSED : CODE_NOT_CHECKED,
      );
    },
    /** Undefined for a URL that is not a finished sign-in. Otherwise settles once it is handled. */
    accept: (url: string): Promise<void> | undefined => {
      // Android hands the same callback over twice.
      if (accepted !== undefined && url === accepted.url) return accepted.done;
      const result = pass.acceptCallback(url);
      if (result === undefined) return undefined;
      show("finishing");
      const done = result.then((isOurs) =>
        show("start", isOurs || pass.status() === "signed-in" ? null : NOT_FINISHED),
      );
      accepted = { url, done };
      return done;
    },
    /** Runs `then` at once in an open app, or as soon as someone signed in. */
    whenOpen: (then: () => void): (() => void) => {
      if (view.screen === "open") {
        then();
        return () => {};
      }
      const stop = subscribe(() => {
        if (view.screen !== "open") return;
        stop();
        then();
      });
      return stop;
    },
  };
}
