/** The sign-in service this server trusts: the one its build pins, or the one its settings name. */
import { type BetaPassIssuer, betaPassIssuer } from "@t3tools/shared/betaPass";
import { importAttester } from "@t3tools/shared/emailAttestation";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Jwk from "effect/jose/Jwk";

import { AdmissionDenied } from "./grants.ts";
import type { MultiplayerStore } from "./MultiplayerStore.ts";

declare const __T3CODE_BUILD_BETA_PASS_ISSUER__: string | undefined;
declare const __T3CODE_BUILD_BETA_PASS_PUBLIC_KEYS__: string | undefined;

const buildValues = Config.all({
  issuer: Config.String("T3CODE_BETA_PASS_ISSUER").pipe(
    Config.withDefault(
      typeof __T3CODE_BUILD_BETA_PASS_ISSUER__ === "undefined"
        ? ""
        : __T3CODE_BUILD_BETA_PASS_ISSUER__,
    ),
  ),
  publicKeys: Config.String("T3CODE_BETA_PASS_PUBLIC_KEYS").pipe(
    Config.withDefault(
      typeof __T3CODE_BUILD_BETA_PASS_PUBLIC_KEYS__ === "undefined"
        ? ""
        : __T3CODE_BUILD_BETA_PASS_PUBLIC_KEYS__,
    ),
  ),
});

/** Undefined in a build without the values. Dies on wrong ones. */
const pinnedIssuer = Effect.flatMap(buildValues, (values) =>
  Effect.sync(() => betaPassIssuer(values.issuer, values.publicKeys)),
);

type Attester = Effect.Success<ReturnType<typeof importAttester>>;

/**
 * Whose word about an email this server takes, one entry per key; none without a service. Settings
 * replace what the build pins as a whole, so half a pair fails instead of being filled in.
 */
export const emailAttesters = Effect.gen(function* () {
  const url = yield* Config.String("T3CODE_EMAIL_ATTESTER_URL").pipe(Config.withDefault(""));
  const pem = yield* Config.String("T3CODE_EMAIL_ATTESTER_PUBLIC_KEY").pipe(Config.withDefault(""));
  if (url || pem) {
    if (!url || !pem || !/^https:\/\/[^/?#@]+\/?$/u.test(url)) return yield* new AdmissionDenied();
    return [yield* importAttester(new URL(url).origin, pem)];
  }
  // Only a new commons refuses to start with wrong values. Any other server goes without email.
  const pinned = yield* pinnedIssuer.pipe(
    Effect.catchDefect((cause) =>
      Effect.as(
        Effect.logWarning("Email sign-in disabled: this build's sign-in service is invalid.", {
          cause,
        }),
        undefined as BetaPassIssuer | undefined,
      ),
    ),
  );
  if (pinned === undefined) return [];
  return yield* Effect.forEach(pinned.keys, ([kid, { jwk }]) =>
    Effect.map(Jwk.importPublic(jwk, jwk.alg), (key): Attester => ({
      issuer: pinned.issuer,
      key,
      kid,
    })),
  );
});

/** The same for a running server. None where the service its owner chose signs people in. */
export const emailAttestersOf = (store: MultiplayerStore["Service"]) =>
  store.ownSignIn() === undefined ? emailAttesters : Effect.succeed([]);

/** What people are told this service is called, next to its host. Empty without a name. */
export const signInServiceName = Config.String("T3CODE_EMAIL_ATTESTER_NAME").pipe(
  Config.withDefault(""),
  Config.map((name) => name.trim()),
);

/** Fails with what is wrong where a commons would not start with these settings. */
export const checkSignInSettings = Effect.andThen(
  pinnedIssuer.pipe(
    Effect.catchDefect(() =>
      Effect.fail(
        "The sign-in service of this build is invalid. Check T3CODE_BETA_PASS_ISSUER and T3CODE_BETA_PASS_PUBLIC_KEYS, or use another build.",
      ),
    ),
  ),
  emailAttesters.pipe(
    Effect.mapError(
      () =>
        "The email sign-in settings are invalid. Set both T3CODE_EMAIL_ATTESTER_URL, an https address without a path, and T3CODE_EMAIL_ATTESTER_PUBLIC_KEY, the service's public key as PEM, or neither.",
    ),
  ),
);
