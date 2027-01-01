import { decodeAllowFile, parseMemberGrant } from "@t3tools/shared/memberIdentity";
import { COMMONS_SIGN_IN_PATH, NormalizedEmail } from "@t3tools/contracts/multiplayer";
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
import { hasOwnerGrant, readPublicOrigins, readUse } from "./isCommons.ts";
import {
  clientSecretName,
  isClosed,
  type SignInLength,
  type SignInService,
  type SignInSetting,
} from "./signInRecords.ts";
import {
  httpsOrigins,
  readSignInState,
  type SignInDefaults,
  signInDefaults,
} from "./signInService.ts";

export interface SignInOptions {
  /** The address of a service, or `z3`. */
  readonly signIn?: string | undefined;
  readonly signInClient?: string | undefined;
  readonly signInLasts?: SignInLength | undefined;
  readonly signInWithLinks?: boolean | undefined;
  readonly signInSecretFile?: string | undefined;
  /** Never from the command line, which other accounts on the machine can read. */
  readonly signInSecret?: Redacted.Redacted | undefined;
  readonly owner?: string | undefined;
  readonly allow?: ReadonlyArray<string>;
  readonly allowFile?: string | undefined;
}

/** What a start sets. Another service, or whether it is the only way in, is for `t3 commons-sign-in`. */
export interface SignInChange {
  readonly settings?: SignInSetting;
  readonly ownerEmail?: string;
  readonly lasts?: SignInLength;
  readonly secret?: { readonly name: string; readonly value: string };
}

export const refuse = (cause: string) => new CliError.UserError({ cause });
const CHANGE = "To change that, stop the server and use t3 commons-sign-in.";
export const NEEDS_HTTPS =
  "People can only sign in with an email at an https:// address, as the sign-in service sends them back there. Start the commons with its own as --public-url https://commons.example.com.";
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

const givenSecret = Effect.fnUntraced(function* (options: SignInOptions) {
  return options.signInSecretFile === undefined
    ? options.signInSecret && (Redacted.value(options.signInSecret).trim() || undefined)
    : yield* readSecretFile(options.signInSecretFile, "--sign-in-client-secret-file");
});

/** The service an owner named, `z3` being the one of this build. Only its form is checked. */
export const readService = Effect.fn("readService")(function* (
  { issuer: z3 }: SignInDefaults,
  asked: {
    readonly address: string;
    readonly client: string | undefined;
    readonly hasSecret: boolean;
    readonly lasts: SignInLength | undefined;
  },
): Effect.fn.Return<SignInService, CliError.UserError> {
  const { address, client, lasts } = asked;
  if (address === "z3" || (z3 !== undefined && address.replace(/\/$/u, "") === z3)) {
    if (z3 === undefined) {
      return yield* refuse(
        "This build names no email service of Z3's. Use one that does, set T3CODE_BETA_PASS_ISSUER to its address, or name a service of your own.",
      );
    }
    if (client !== undefined || asked.hasSecret) {
      return yield* refuse(
        "Z3's service knows a commons by its address. Leave out the client ID and the client secret, also in T3CODE_SIGN_IN_CLIENT_SECRET.",
      );
    }
    if (lasts === "token") {
      return yield* refuse(
        "The ID tokens of Z3's service last five minutes, which says nothing about how long someone should stay signed in. Use a length such as 7d.",
      );
    }
    return { issuer: z3, clientId: undefined };
  }
  const problem = issuerProblem(address);
  if (problem !== undefined) return yield* refuse(problem);
  return { issuer: address, clientId: client?.trim() || undefined };
});

/** Asks the service itself whether it can sign people in, and about the client where it is known. */
export const checkService = Effect.fn("checkService")(
  function* (
    { issuer, clientId }: SignInService,
    secret: string | undefined,
    origin: string | undefined,
  ) {
    const client = clientId ?? origin;
    const service = yield* makeAuthorizer({ issuer, clientId: client ?? "" }, secret);
    yield* service.check();
    if (client !== undefined && origin !== undefined) {
      yield* service.checkClient(`${origin}${COMMONS_SIGN_IN_PATH}`);
    }
  },
  Effect.scoped,
  Effect.provide(FetchHttpClient.layer),
);

/** What `--sign-in` and its client set for a personal environment, which remembers neither. */
export const readPersonalSignIn = Effect.fn("readPersonalSignIn")(function* (
  options: SignInOptions,
) {
  if (options.signInLasts !== undefined || options.signInWithLinks) {
    return yield* refuse("--sign-in-lasts and --sign-in-with-links require --commons.");
  }
  if (options.signIn === undefined) {
    if (options.signInClient !== undefined || options.signInSecretFile !== undefined) {
      return yield* refuse(
        "--sign-in-client and --sign-in-client-secret-file need --sign-in https://id.example.com.",
      );
    }
    return undefined;
  }
  const secret = yield* givenSecret(options);
  const service = yield* readService(yield* signInDefaults, {
    address: options.signIn,
    client: options.signInClient,
    hasSecret: secret !== undefined,
    lasts: undefined,
  });
  return { ...service, secret: secret === undefined ? undefined : Redacted.make(secret) };
});

type PublicUrl = NonNullable<ServerConfig.ServerConfig["Service"]["publicUrl"]> & {
  /** One more, an https one, which is asked for once this is checked. */
  readonly isAutomatic?: boolean;
};

/**
 * What the sign-in options of `t3 serve` ask for of a commons, checked with the service itself where
 * a new one is made with no other way in. It writes nothing.
 */
export const checkSignIn = Effect.fn("checkSignIn")(function* (
  config: { readonly dbPath: string; readonly publicUrl: PublicUrl | undefined },
  options: SignInOptions,
): Effect.fn.Return<SignInChange, CliError.UserError, FileSystem.FileSystem> {
  if (options.signInLasts !== undefined && options.signInWithLinks) {
    return yield* refuse(
      "--sign-in-lasts makes signing in the only way into a commons, and --sign-in-with-links one of several. Use one of them.",
    );
  }
  const { signInLasts: lasts } = options;
  if (lasts !== undefined && lasts !== "token" && Duration.toMillis(lasts) <= 0) {
    return yield* refuse("--sign-in-lasts takes a length such as 7d or 365d, or token.");
  }
  // Left over from an earlier start, maybe with another sign-in, once the owner is known.
  const owner = hasOwnerGrant(config.dbPath) ? undefined : options.owner;
  const ownerEmail = ownerEmailOf(owner);
  if (owner?.startsWith("email:") && ownerEmail === undefined) {
    return yield* refuse("--owner takes one email address, as in --owner email:me@example.com.");
  }
  const known = ownerEmail === undefined ? {} : { ownerEmail };
  return readUse(config.dbPath) === "commons"
    ? { ...known, ...(yield* checkExisting(config, options)) }
    : { ...known, ...(yield* checkNew(config, options, ownerEmail)) };
});

const checkExisting = Effect.fnUntraced(function* (
  { dbPath, publicUrl }: { readonly dbPath: string; readonly publicUrl: PublicUrl | undefined },
  options: SignInOptions,
): Effect.fn.Return<SignInChange, CliError.UserError, FileSystem.FileSystem> {
  const { signIn: address, signInClient: client, signInLasts: lasts } = options;
  const defaults = yield* signInDefaults;
  const { setting, service } = readSignInState(dbPath, defaults);
  if (isClosed(setting)) {
    if (options.signInWithLinks) {
      return yield* refuse(
        `Signing in is the only way into this commons. Leave out --sign-in-with-links. ${CHANGE}`,
      );
    }
    // The variable never replaces an address that a commons remembers.
    if (
      publicUrl?.replacesRecorded &&
      !publicUrl.isAutomatic &&
      httpsOrigins(publicUrl.origins).length === 0
    ) {
      return yield* refuse(NEEDS_HTTPS);
    }
    yield* checkPeople(options);
  } else if (lasts !== undefined) {
    return yield* refuse(
      `Links and keys let people into this commons too, so how long a sign-in lasts cannot be set. Leave out --sign-in-lasts. ${CHANGE}`,
    );
  }
  const isZ3 = service !== undefined && service.issuer === defaults.issuer;
  const clientId = service && (service.clientId ?? httpsOrigins(readPublicOrigins(dbPath))[0]);
  const isSame = {
    issuer: address === undefined || address === service?.issuer || (address === "z3" && isZ3),
    client: client === undefined || client.trim() === clientId,
  };
  if (!isSame.issuer || !isSame.client) {
    return yield* refuse(
      `${
        service === undefined
          ? "Nobody signs in to this commons with an email yet."
          : `People sign in to this commons at ${service.issuer}${
              service.clientId === undefined ? "" : ` as the client ${service.clientId}`
            }.`
      } Leave out --sign-in and --sign-in-client. ${CHANGE}`,
    );
  }
  // A secret left over from another service must neither replace this one's nor be sent to it, and
  // a leftover length must not undo what `t3 commons-sign-in` set.
  const isMeant =
    (address !== undefined || isZ3) && (client !== undefined || service?.clientId === undefined);
  const hasSecret = (options.signInSecretFile ?? options.signInSecret) !== undefined;
  if (hasSecret && (!isMeant || isZ3)) {
    yield* Effect.logWarning(
      isZ3
        ? "The client secret was ignored. Z3's service takes none."
        : "The client secret was ignored. It counts only together with --sign-in and --sign-in-client.",
    );
  }
  if (lasts !== undefined && !isMeant) {
    yield* Effect.logWarning(
      "--sign-in-lasts was ignored. It counts only together with --sign-in and --sign-in-client.",
    );
  }
  if (isZ3 && lasts === "token") {
    yield* readService(defaults, { address: "z3", client: undefined, hasSecret: false, lasts });
  }
  const secret = isMeant && !isZ3 ? yield* givenSecret(options) : undefined;
  return {
    // Only read, so that a service can pass the same options on every start.
    ...(isMeant && lasts !== undefined ? { lasts } : {}),
    ...(secret && service ? { secret: { name: clientSecretName(service), value: secret } } : {}),
  };
});

const checkNew = Effect.fnUntraced(function* (
  { publicUrl }: { readonly publicUrl: PublicUrl | undefined },
  options: SignInOptions,
  ownerEmail: string | undefined,
): Effect.fn.Return<SignInChange, CliError.UserError, FileSystem.FileSystem> {
  const { signIn: address, signInClient: client, signInLasts: lasts } = options;
  if (address === undefined && (client ?? options.signInSecretFile) !== undefined) {
    return yield* refuse(
      "--sign-in-client and --sign-in-client-secret-file need --sign-in https://id.example.com. Nothing was changed.",
    );
  }
  // Z3's service, beside links and keys. Nothing to remember.
  if (address === undefined && lasts === undefined) return {};
  const defaults = yield* signInDefaults;
  if (address === undefined && defaults.namedAnother) {
    return yield* refuse(
      "T3CODE_EMAIL_ATTESTER_URL named another service than Z3's and no longer does anything. Say who signs people in with --sign-in z3 or the address of an OpenID Connect service. Nothing was changed.",
    );
  }
  const secret = address === undefined ? undefined : yield* givenSecret(options);
  const service = yield* readService(defaults, {
    address: address ?? "z3",
    client,
    hasSecret: secret !== undefined,
    lasts,
  });
  if (service.issuer !== defaults.issuer && lasts === undefined && !options.signInWithLinks) {
    return yield* refuse(
      "Say also whether signing in there is the only way into the commons. --sign-in-lasts 7d (or 365d, or token) makes it that, and each device signs in again after that long. With --sign-in-with-links, links and keys let people in too. Nothing was changed.",
    );
  }
  const origin = httpsOrigins(publicUrl?.origins ?? [])[0];
  if (lasts !== undefined) {
    if (origin === undefined && !publicUrl?.isAutomatic) return yield* refuse(NEEDS_HTTPS);
    if (ownerEmail === undefined) {
      return yield* refuse(
        "Where signing in is the only way in, the owner is an email address too. Add --owner email:me@example.com. Nothing was changed.",
      );
    }
    yield* checkPeople(options);
  }
  // An address that is still to come goes first, and nobody knows the client by it yet.
  const check = checkService(service, secret, publicUrl?.isAutomatic ? undefined : origin);
  yield* lasts !== undefined
    ? Effect.mapError(check, ({ message }) => refuse(`${message} Nothing was changed.`))
    : Effect.catch(check, ({ message }) =>
        Effect.logWarning(
          `Nobody can sign in with an email yet, but links and keys work. ${message}`,
        ),
      );
  return {
    settings: { ...service, lasts },
    ...(secret ? { secret: { name: clientSecretName(service), value: secret } } : {}),
  };
});

/** Someone with only a key could never sign in. */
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
  if (Option.exists(people, (all) => all.some(({ email }) => !email))) {
    return yield* refuse(
      "Signing in is the only way into this commons, so everyone in --allow and --allow-file needs an email address, as in --allow 'Name=email:name@example.com'. People who are here already need not be listed.",
    );
  }
});
