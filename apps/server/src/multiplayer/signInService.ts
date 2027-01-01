/** Which OpenID Connect service tells this server who has which email. */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

import { readMustChoose, readPublicOrigin, readSignInSetting } from "./isCommons.ts";
import type { SignInService } from "./signInRecords.ts";

declare const __T3CODE_BUILD_BETA_PASS_ISSUER__: string | undefined;

/** Settings of the email sign-in from before. They do nothing but say what the owner had chosen. */
const LEFTOVERS = [
  "T3CODE_EMAIL_ATTESTER_URL",
  "T3CODE_EMAIL_ATTESTER_PUBLIC_KEY",
  "T3CODE_EMAIL_ATTESTER_NAME",
  "T3CODE_EMAIL_ORIGINS",
] as const;

const settings = Config.all({
  issuer: Config.String("T3CODE_BETA_PASS_ISSUER").pipe(
    Config.withDefault(
      typeof __T3CODE_BUILD_BETA_PASS_ISSUER__ === "undefined"
        ? ""
        : __T3CODE_BUILD_BETA_PASS_ISSUER__,
    ),
  ),
  leftovers: Config.all(
    LEFTOVERS.map((name) =>
      Config.String(name).pipe(
        Config.withDefault(""),
        Config.map((value) => value.trim()),
      ),
    ),
  ),
});

const originOf = (address: string) => {
  const url = URL.parse(address.trim());
  return url?.protocol === "https:" && url.pathname === "/" && url.search === "" && url.hash === ""
    ? url.origin
    : undefined;
};

export interface SignInDefaults {
  /** Z3's service, as this build names it. */
  readonly issuer: string | undefined;
  readonly isInvalid: boolean;
  /** Settings that are still there and no longer do anything. */
  readonly leftovers: ReadonlyArray<string>;
  /** The service they named. */
  readonly attester: string | undefined;
  /** They named another service. Nobody may be moved to Z3's list without the owner's word. */
  readonly namedAnother: boolean;
}

export const signInDefaults = Effect.map(
  settings,
  ({ issuer: named, leftovers }): SignInDefaults => {
    const issuer = originOf(named);
    const [attester = ""] = leftovers;
    return {
      issuer,
      isInvalid: named.trim() !== "" && issuer === undefined,
      attester: originOf(attester),
      leftovers: LEFTOVERS.filter((_, index) => leftovers[index] !== ""),
      namedAnother: attester !== "" && (issuer === undefined || originOf(attester) !== issuer),
    };
  },
).pipe(Effect.orDie);

/** The service that checks emails: the chosen one, or Z3's while nobody has to choose first. */
export const serviceOf = (
  chosen: SignInService | undefined,
  mustChoose: boolean,
  { issuer }: Pick<SignInDefaults, "issuer">,
): SignInService | undefined =>
  chosen ?? (mustChoose || issuer === undefined ? undefined : { issuer, clientId: undefined });

/** What the owner of this commons set, and the service that checks emails here. */
export const readSignInState = (databasePath: string, defaults: SignInDefaults) => {
  const setting = readSignInSetting(databasePath);
  const mustChoose = defaults.namedAnother || readMustChoose(databasePath);
  return { setting, service: serviceOf(setting, mustChoose, defaults) };
};

/** Whether people can sign in to this commons with an email. */
export const hasEmailSignIn = (databasePath: string) =>
  Effect.map(
    signInDefaults,
    (defaults) =>
      readPublicOrigin(databasePath) !== undefined &&
      readSignInState(databasePath, defaults).service !== undefined,
  );

/** People can only come back from a service to an https address. The first one is the client ID too. */
export const httpsOrigins = (origins: ReadonlyArray<string>) =>
  origins.filter((origin) => origin.startsWith("https://"));
