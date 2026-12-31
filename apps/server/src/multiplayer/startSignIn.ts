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
import { hasOwnerGrant, readOwnSignIn, readUse } from "./isCommons.ts";
import { clientSecretName, type OwnSignIn } from "./signInRecords.ts";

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

/** What a start sets. Another service, or none, is for `t3 commons-sign-in` to set. */
export interface SignInChange {
  readonly settings?: OwnSignIn;
  readonly ownerEmail?: string;
  readonly lasts?: OwnSignIn["lasts"];
  readonly secret?: { readonly name: string; readonly value: string };
}

export const refuse = (cause: string) => new CliError.UserError({ cause });
/** The one way from one service to another. */
const CHANGE = "To change who signs people in, stop the server and use t3 commons-sign-in.";
const isEmail = Schema.is(NormalizedEmail);

const ownerEmailOf = (owner: string | undefined) => {
  if (owner?.startsWith("email:") !== true) return undefined;
  const email = owner.slice("email:".length).trim().toLowerCase();
  return isEmail(email) ? email : undefined;
};

export const readSecretFile = Effect.fn("readSecretFile")(function* (path: string, option: string) {
  const fs = yield* FileSystem.FileSystem;
  const secret = yield* fs
    .readFileString(path)
    .pipe(Effect.mapError(() => refuse(`The file of ${option} is unreadable.`)));
  if (!secret.trim()) return yield* refuse(`The file of ${option} is empty.`);
  return secret.trim();
});

/** Asks the service itself whether it can sign people in, and about the client where it is known. */
export const checkService = Effect.fn("checkService")(
  function* (
    settings: Pick<OwnSignIn, "issuer" | "clientId">,
    secret: string | undefined,
    redirectUri?: string,
  ) {
    const service = yield* makeAuthorizer(settings, secret);
    yield* service.check();
    if (redirectUri !== undefined) yield* service.checkClient(redirectUri);
  },
  Effect.scoped,
  Effect.provide(FetchHttpClient.layer),
  Effect.mapError((error) => refuse(`${error.message} Nothing was changed.`)),
);

/** Whether these are all the addresses that a commons with its own sign-in can have. */
export const isOneAddress = (origins: ReadonlyArray<string>) =>
  origins.length === 1 && origins.every(isHttps);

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
      `People sign in to this commons with Z3's own sign-in. Start it without --sign-in and the options beside it. ${CHANGE}`,
    );
  }
  // The variable never replaces an address that a commons remembers.
  if (config.publicUrl && (own === undefined || config.publicUrl.replacesRecorded)) {
    const { origins, isAutomatic } = config.publicUrl;
    if (isAutomatic ? origins.length > 0 : !isOneAddress(origins)) {
      return yield* refuse(NEEDS_ONE_ADDRESS);
    }
  } else if (own === undefined) {
    return yield* refuse(NEEDS_ONE_ADDRESS);
  }
  // Left over from an earlier start, maybe with another sign-in, once the owner is known.
  const owner = hasOwnerGrant(config.dbPath) ? undefined : options.owner;
  const ownerEmail = ownerEmailOf(owner);
  if (owner !== undefined && ownerEmail === undefined) {
    return yield* refuse(
      "The owner of a commons with its own sign-in is an email address. Pass it as --owner email:me@example.com.",
    );
  }
  yield* checkPeople(options);
  if (lasts !== undefined && lasts !== "token" && Duration.toMillis(lasts) <= 0) {
    return yield* refuse("--sign-in-lasts takes a length such as 7d or 365d, or token.");
  }
  if (own !== undefined) {
    if ((issuer ?? own.issuer) !== own.issuer || (clientId ?? own.clientId) !== own.clientId) {
      return yield* refuse(
        `People sign in to this commons at ${own.issuer} as the client ${own.clientId}. Leave out --sign-in and --sign-in-client. ${CHANGE}`,
      );
    }
    // A secret left over from another service must neither replace this one's nor be sent to it, and
    // a leftover length must not undo what `t3 commons-sign-in` set.
    const isMeant = issuer !== undefined && clientId !== undefined;
    for (const [what, given] of [
      ["The client secret", options.signInSecretFile ?? options.signInSecret],
      ["--sign-in-lasts", lasts],
    ] as const) {
      if (isMeant || given === undefined) continue;
      yield* Effect.logWarning(
        `${what} was ignored. It counts only together with --sign-in and --sign-in-client.`,
      );
    }
    const secret = isMeant ? yield* givenSecret(options) : undefined;
    return {
      // Only read, so that a service can pass the same options on every start.
      ...(ownerEmail === undefined ? {} : { ownerEmail }),
      ...(isMeant && lasts !== undefined ? { lasts } : {}),
      ...(secret ? { secret: { name: clientSecretName(own), value: secret } } : {}),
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
  const secret = yield* givenSecret(options);
  yield* checkService(settings, secret);
  return {
    settings,
    ownerEmail,
    ...(secret ? { secret: { name: clientSecretName(settings), value: secret } } : {}),
  };
});

const givenSecret = Effect.fnUntraced(function* (options: SignInOptions) {
  return options.signInSecretFile === undefined
    ? options.signInSecret && (Redacted.value(options.signInSecret).trim() || undefined)
    : yield* readSecretFile(options.signInSecretFile, "--sign-in-client-secret-file");
});

const isHttps = (origin: string) => origin.startsWith("https://");
export const NEEDS_ONE_ADDRESS =
  "A commons with its own sign-in has exactly one address, and it is https://. The sign-in service sends people back there. Start the commons with it as --public-url https://commons.example.com.";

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
      "People join a commons with its own sign-in with their email address only. Take every key out of --allow and --allow-file, as in --allow 'Name=email:name@example.com'. People who are here already need not be listed.",
    );
  }
});
