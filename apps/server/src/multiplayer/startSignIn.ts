import { decodeAllowFile, parseMemberGrant } from "@t3tools/shared/memberIdentity";
import { NormalizedEmail } from "@t3tools/contracts/multiplayer";
import * as CliError from "effect/cli/CliError";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type * as ServerConfig from "../config.ts";
import { issuerProblem, makeAuthorizer } from "./Authorizer.ts";
import { readOwnSignIn, readUse } from "./isCommons.ts";
import type { OwnSignIn } from "./signInRecords.ts";

export interface SignInOptions {
  readonly signIn?: string | undefined;
  readonly signInClient?: string | undefined;
  readonly signInLasts?: OwnSignIn["lasts"] | undefined;
  readonly signInSecretFile?: string | undefined;
  /** Never from the command line, which other accounts on the machine can read. */
  readonly signInSecret?: Redacted.Redacted | undefined;
  readonly owner?: string | undefined;
  readonly allow?: ReadonlyArray<string>;
  readonly allowFile?: string | undefined;
}

/** What a start sets. A commons that has a sign-in keeps its service, and its owner once it has one. */
export interface SignInChange {
  readonly settings?: OwnSignIn;
  readonly ownerEmail?: string;
  readonly lasts?: OwnSignIn["lasts"];
  readonly secret?: string;
}

const refuse = (cause: string) => new CliError.UserError({ cause });
const isEmail = Schema.is(NormalizedEmail);

const ownerEmailOf = (owner: string | undefined) => {
  if (owner?.startsWith("email:") !== true) return undefined;
  const email = owner.slice("email:".length).trim().toLowerCase();
  return isEmail(email) ? email : undefined;
};

/**
 * What the sign-in options of `t3 serve --commons` ask for, checked with the service itself where a
 * new commons is made. It writes nothing. Undefined where neither the commons nor the command has
 * a sign-in of its own.
 */
export const checkSignIn = Effect.fn("checkSignIn")(function* (
  config: {
    readonly dbPath: string;
    readonly publicUrl:
      | (NonNullable<ServerConfig.ServerConfig["Service"]["publicUrl"]> & {
          /** One more, which is asked for once this is checked. */
          readonly isAutomatic?: boolean;
        })
      | undefined;
  },
  options: SignInOptions,
): Effect.fn.Return<SignInChange | undefined, CliError.UserError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const own = readOwnSignIn(config.dbPath);
  const { signIn: issuer, signInClient: clientId, signInLasts: lasts } = options;
  const isAsked =
    issuer !== undefined ||
    clientId !== undefined ||
    lasts !== undefined ||
    options.signInSecretFile !== undefined;
  if (own === undefined && !isAsked) return undefined;
  if (own === undefined && readUse(config.dbPath) === "commons") {
    return yield* refuse(
      "People sign in to this commons in Z3 itself, and that cannot change. Only a new commons can have a sign-in service of its own. Start this one without --sign-in and the options beside it.",
    );
  }
  // The variable never replaces an address that a commons remembers.
  if (config.publicUrl && (own === undefined || config.publicUrl.replacesRecorded)) {
    const { origins, isAutomatic } = config.publicUrl;
    if (origins.length + (isAutomatic ? 1 : 0) !== 1 || !origins.every(isHttps)) {
      return yield* refuse(NEEDS_ONE_ADDRESS);
    }
  } else if (own === undefined) {
    return yield* refuse(NEEDS_ONE_ADDRESS);
  }
  const ownerEmail = ownerEmailOf(options.owner);
  if (options.owner !== undefined && ownerEmail === undefined) {
    return yield* refuse(
      "The owner of a commons with its own sign-in is an email address. Pass it as --owner email:me@example.com.",
    );
  }
  yield* checkPeople(options);
  if (lasts !== undefined && lasts !== "token" && Duration.toMillis(lasts) <= 0) {
    return yield* refuse("--sign-in-lasts takes a length such as 7d or 365d, or token.");
  }
  const fileSecret =
    options.signInSecretFile === undefined
      ? undefined
      : yield* fs
          .readFileString(options.signInSecretFile)
          .pipe(
            Effect.mapError(() =>
              refuse("The file of --sign-in-client-secret-file is unreadable."),
            ),
          );
  const secret = (
    fileSecret ??
    (options.signInSecret && Redacted.value(options.signInSecret))
  )?.trim();
  if (fileSecret !== undefined && !secret) {
    return yield* refuse("The file of --sign-in-client-secret-file is empty.");
  }
  if (own !== undefined) {
    if ((issuer ?? own.issuer) !== own.issuer || (clientId ?? own.clientId) !== own.clientId) {
      return yield* refuse(
        `People sign in to this commons at ${own.issuer} as the client ${own.clientId}, and that cannot change. Leave out --sign-in and --sign-in-client. Only a new commons can use another service.`,
      );
    }
    return {
      // Only read, so that a service can pass the same options on every start.
      ...(ownerEmail === undefined ? {} : { ownerEmail }),
      ...(lasts === undefined ? {} : { lasts }),
      ...(secret ? { secret } : {}),
    };
  }
  if (
    issuer === undefined ||
    !clientId?.trim() ||
    lasts === undefined ||
    ownerEmail === undefined
  ) {
    const missing = [
      issuer === undefined && "--sign-in https://id.example.com",
      !clientId?.trim() && "--sign-in-client <client ID>",
      lasts === undefined && "--sign-in-lasts 7d (or 365d, or token)",
      ownerEmail === undefined && "--owner email:me@example.com",
    ].filter((option) => option !== false);
    return yield* refuse(
      `A new commons with its own sign-in also needs ${missing.join(", ")}. Nothing was changed.`,
    );
  }
  const problem = issuerProblem(issuer);
  if (problem !== undefined) return yield* refuse(problem);
  const settings: OwnSignIn = { issuer, clientId: clientId.trim(), lasts };
  yield* Effect.scoped(
    Effect.flatMap(makeAuthorizer(settings, secret || undefined), (service) => service.discover()),
  ).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError((error) => refuse(`${error.message} Nothing was changed.`)),
  );
  return { settings, ownerEmail, ...(secret ? { secret } : {}) };
});

const isHttps = (origin: string) => origin.startsWith("https://");
const NEEDS_ONE_ADDRESS =
  "A commons with its own sign-in has exactly one address, and it is https://. The sign-in service sends people back there. Pass it as --public-url https://commons.example.com.";

/** Someone with only a key, or also one, could never sign in. */
const checkPeople = Effect.fnUntraced(function* ({ allow = [], allowFile }: SignInOptions) {
  const fs = yield* FileSystem.FileSystem;
  const people = yield* (
    allowFile === undefined ? Effect.succeed("[]") : fs.readFileString(allowFile)
  ).pipe(
    Effect.flatMap((file) =>
      Effect.try({
        try: () => [...allow, ...decodeAllowFile(file)].map(parseMemberGrant),
        catch: () => refuse("The people to allow could not be read."),
      }),
    ),
    // `startShared` says what is wrong with it.
    Effect.option,
  );
  if (Option.exists(people, (all) => all.some(({ email, keys }) => !email || keys.length > 0))) {
    return yield* refuse(
      "People join a commons with its own sign-in with their email address only. Pass them as --allow 'Name=email:name@example.com'.",
    );
  }
});
