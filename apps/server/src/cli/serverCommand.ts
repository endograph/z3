import { SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE } from "@t3tools/contracts/desktopBootstrap";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as CliError from "effect/cli/CliError";

import { awaitServiceLauncherStop } from "../cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../config.ts";
import { stopOnLauncherLoss } from "../launcherWatch.ts";
import * as ProcessRunner from "../processRunner.ts";
import { isCommons } from "../multiplayer/isCommons.ts";
import type { SignInChange, SignInOptions } from "../multiplayer/startSignIn.ts";
import { parsePublicUrl } from "../multiplayer/publicUrl.ts";
import { runServer } from "../serverStartup.ts";
import * as AutomaticPort from "./automaticPort.ts";
import {
  type CliServerFlags,
  normalizeServerCwdArgument,
  resolveServerConfig,
  sharedServerCommandFlags,
  TtlFromString,
} from "./config.ts";
import { markServerRunning } from "./serverStop.ts";

const encodeCommand = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

class IncompatibleDatabaseError extends Schema.TaggedError<IncompatibleDatabaseError>()(
  "IncompatibleDatabaseError",
  { cause: Schema.Defect() },
) {
  override readonly [Runtime.errorExitCode] = SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE;
  override get message() {
    return "This build cannot use the database's migration history.";
  }
}

const readPublicUrl = Effect.fnUntraced(function* (flags: ReadonlyArray<string>) {
  const fromEnv = (yield* Config.String("T3CODE_PUBLIC_URL").pipe(Config.withDefault(""))).trim();
  const values = flags.length > 0 ? flags : fromEnv === "" ? [] : [fromEnv];
  if (values.length === 0) return undefined;
  const parsed = parsePublicUrl(values);
  if ("problem" in parsed) return yield* new CliError.UserError({ cause: parsed.problem });
  // A service sets the variable on every start, where nobody could approve the address.
  if (parsed.isAutomatic && flags.length === 0)
    return yield* new CliError.UserError({
      cause:
        "T3CODE_PUBLIC_URL cannot be auto. Run t3 commons-address --get, and set the address it prints.",
    });
  return { ...parsed, replacesRecorded: flags.length > 0 };
});

// Untraced: a span that lasts the whole process would parent everything the server does.
const runServerCommand = Effect.fnUntraced(
  function* (
    flags: CliServerFlags,
    options?: SignInOptions & {
      readonly startupPresentation?: ServerConfig.StartupPresentation;
      readonly forceAutoBootstrapProjectFromCwd?: boolean;
      readonly rejectRunningServer?: boolean;
      readonly shared?: boolean;
      readonly publicUrl?: ReadonlyArray<string>;
    },
  ) {
    // First: a supervisor can also stop the server while it is still starting.
    yield* markServerRunning;
    const platform = yield* HostProcess.Platform;
    // Before config resolution, which claims a port and creates directories. serverStartup.ts loads
    // the application later, while the login shell runs. Windows has no login shell to wait for, and
    // loading modules beside its registry PATH read can use up that read's timeout.
    const [DatabaseMaintenance] = yield* Effect.promise(() =>
      Promise.all([
        import("../persistence/DatabaseMaintenance.ts"),
        platform === "win32" ? import("../server.ts") : undefined,
      ]),
    );
    const publicUrl =
      options?.publicUrl === undefined ? undefined : yield* readPublicUrl(options.publicUrl);
    const logLevel = yield* GlobalFlag.LogLevel;
    const selectAutomaticPort = yield* AutomaticPort.make.pipe(Effect.provide(ProcessRunner.layer));
    const config: ServerConfig.ServerConfig["Service"] & {
      publicUrl: typeof publicUrl;
      signIn?: ServerConfig.ServerConfig["Service"]["signIn"];
    } = {
      ...(yield* resolveServerConfig(flags, logLevel, { ...options, selectAutomaticPort })),
      memberOwnerConfigured: options?.owner !== undefined,
      publicUrl,
    };
    if (
      !options?.shared &&
      (options?.owner !== undefined || options?.allow?.length || options?.allowFile !== undefined)
    ) {
      return yield* new CliError.UserError({
        cause: "--owner, --allow and --allow-file require --commons.",
      });
    }
    // Stored project roots are trimmed, so bootstrapping here could open a sibling instead.
    if (config.autoBootstrapProjectFromCwd && config.cwd !== config.cwd.trimEnd()) {
      return yield* new CliError.UserError({
        cause:
          "Project paths cannot end in whitespace. Rename the folder or start T3 Code from another directory.",
      });
    }
    let signIn: SignInChange | undefined;
    if (options?.publicUrl !== undefined) {
      const { checkSignIn, readPersonalSignIn } = yield* Effect.promise(
        () => import("../multiplayer/startSignIn.ts"),
      );
      const signInSecret = Option.getOrUndefined(
        yield* Config.Redacted("T3CODE_SIGN_IN_CLIENT_SECRET").pipe(Config.option),
      );
      // Also without --commons where this is one, since any start can replace the address.
      if (options.shared || isCommons(config.dbPath)) {
        signIn = yield* checkSignIn(config, { ...options, signInSecret });
      } else {
        config.signIn = yield* readPersonalSignIn({ ...options, signInSecret });
      }
    }
    if (config.publicUrl?.isAutomatic) {
      const [{ checkCanShare }, { ensureAddress }] = yield* Effect.promise(() =>
        Promise.all([
          import("../multiplayer/startShared.ts"),
          import("../multiplayer/commonsAddress.ts"),
        ]),
      );
      // Before asking anyone to approve an address for an environment that cannot have one.
      if ((yield* checkCanShare(config)) === "unused" && !options?.shared)
        return yield* new CliError.UserError({ cause: "--public-url auto requires --commons." });
      const origin = yield* ensureAddress(config);
      config.publicUrl = {
        ...config.publicUrl,
        origins: [...new Set([origin, ...config.publicUrl.origins])],
      };
    }
    if (options?.shared === true) {
      const { startShared } = yield* Effect.promise(() => import("../multiplayer/startShared.ts"));
      yield* startShared(config, { ...options, signIn });
    }
    const run = Effect.raceFirst(
      DatabaseMaintenance.withReclaimOnExit(
        config,
        runServer.pipe(Effect.provideService(ServerConfig.ServerConfig, config)),
      ),
      awaitServiceLauncherStop().pipe(Effect.andThen(Effect.interrupt)),
    );
    if (config.mode !== "desktop" || config.desktopBootstrapToken === undefined) return yield* run;
    if (platform === "win32") {
      // Only the desktop parent owns the write end of this otherwise unused pipe.
      const shutdown = () => {
        process.emit("SIGTERM");
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          process.stdin.once("data", shutdown);
        }),
        () =>
          Effect.sync(() => {
            process.stdin.off("data", shutdown);
            process.stdin.pause();
          }),
      );
    }
    return yield* stopOnLauncherLoss(run).pipe(
      Effect.catchTags({
        MigrationError: (cause) =>
          Effect.fail(cause.kind === "BadState" ? new IncompatibleDatabaseError({ cause }) : cause),
      }),
    );
  },
  Effect.provideService(References.LogToStderr, false),
);

export const runDefaultServerCommand = Effect.fnUntraced(function* (flags: CliServerFlags) {
  if (Option.isSome(flags.cwd)) {
    const cwd = yield* normalizeServerCwdArgument(flags.cwd.value);
    const fs = yield* FileSystem.FileSystem;
    const platform = yield* HostProcess.Platform;
    const explicitPath =
      cwd === "." ||
      cwd === ".." ||
      cwd === "~" ||
      /[/\\]/.test(cwd) ||
      (platform === "win32" && /^[a-z]:/i.test(cwd));
    if (!explicitPath && (!(yield* fs.exists(cwd)) || (yield* fs.stat(cwd)).type !== "Directory")) {
      return yield* new CliError.UserError({
        cause: cwd,
        userMessage: `Unknown command ${yield* encodeCommand(cwd)}. Use "t3 --help" for commands or an explicit path such as "t3 ./my-project" for a new directory.`,
      });
    }
  }
  return yield* runServerCommand(flags, { rejectRunningServer: true });
});

export const startCommand = Command.make("start", { ...sharedServerCommandFlags }).pipe(
  Command.withDescription("Same as `t3`."),
  Command.unlisted,
  Command.withHandler((flags) => runServerCommand(flags, { rejectRunningServer: true })),
);

// Serve never bootstraps a project, so it does not offer the flag that asks for one.
const { autoBootstrapProjectFromCwd: _, ...serveCommandFlags } = sharedServerCommandFlags;

const commonsFlag = Flag.Boolean("commons").pipe(
  // Servers set up before the rename still start with it.
  Flag.withAlias("shared"),
  Flag.withFallbackConfig(Config.Boolean("T3CODE_SHARED")),
  Flag.withDescription(
    "On the first start, make this a commons: an environment you share with people you invite (equivalent to T3CODE_SHARED).",
  ),
  Flag.withDefault(false),
);

export const serveCommand = Command.make("serve", {
  ...serveCommandFlags,
  shared: commonsFlag,
  owner: Flag.String("owner").pipe(
    Flag.withDescription(
      "For a new commons: your email as email:me@example.com, or comma-separated owner key IDs. Suppresses the startup pairing secret.",
    ),
    Flag.optional,
  ),
  allow: Flag.String("allow").pipe(
    Flag.withDescription(
      "Name=email:address;key:algorithm:fingerprint. Either factor may stand alone.",
    ),
    Flag.atLeast(0),
  ),
  allowFile: Flag.String("allow-file").pipe(
    Flag.withDescription("JSON array of --allow strings."),
    Flag.optional,
  ),
  publicUrl: Flag.String("public-url").pipe(
    Flag.withDescription(
      "The address people open, such as https://commons.example.com. Repeat it or separate several with commas. `auto` gets one below onz3.app that you approve in a browser. A new commons needs it, or `none` if it is reached only through T3 Connect or from this machine, and remembers it. T3CODE_PUBLIC_URL does the same, but never replaces an address a commons remembers.",
    ),
    Flag.atLeast(0),
  ),
  signIn: Flag.String("sign-in").pipe(
    Flag.withDescription(
      "Who checks people's emails: `z3`, which is the default, or the https:// address of another OpenID Connect service. Register the commons there with the redirect address https://<commons>/sign-in. Once a commons runs, t3 commons-sign-in changes it. An environment that is no commons takes it at every start.",
    ),
    Flag.optional,
  ),
  signInClient: Flag.String("sign-in-client").pipe(
    Flag.withDescription(
      "The client ID at that service. Without it, that is the commons's own https:// address.",
    ),
    Flag.optional,
  ),
  signInLasts: Flag.String("sign-in-lasts").pipe(
    Flag.withSchema(Schema.Union([Schema.Literal("token"), TtlFromString])),
    Flag.withDescription(
      "For a new commons: signing in with an email is the only way in, and each device signs in again after this long, whether it was used or not. A length such as `7d` or `365d`, or `token` for as long as the service's ID token says. A later start can change the length for new sign-ins.",
    ),
    Flag.optional,
  ),
  signInWithLinks: Flag.Boolean("sign-in-with-links").pipe(
    Flag.withDescription(
      "For a new commons: links and keys let people in too. That is the default with Z3's service. With another, say either this or --sign-in-lasts.",
    ),
    Flag.withDefault(false),
  ),
  signInSecretFile: Flag.String("sign-in-client-secret-file").pipe(
    Flag.withDescription(
      "A file with the client secret, for a service that insists on one. T3CODE_SIGN_IN_CLIENT_SECRET does the same. A commons remembers it. Once it runs, a new secret counts only together with --sign-in and --sign-in-client.",
    ),
    Flag.optional,
  ),
  // Services set up during the private beta may still pass it. It does nothing now.
  betaGate: Flag.String("beta-gate").pipe(Flag.withHidden, Flag.optional),
}).pipe(
  Command.withShortDescription("Run T3 Code in this terminal, with no browser."),
  Command.withDescription(
    "Run T3 Code in this terminal without opening a browser, and print pairing details. The background service runs this too, without printing them: pair with `t3 pair`. To set up access from your other devices, run `t3 up`.",
  ),
  Command.withHandler(
    ({
      shared,
      owner,
      allow,
      allowFile,
      publicUrl,
      signIn,
      signInClient,
      signInLasts,
      signInWithLinks,
      signInSecretFile,
      betaGate: _,
      ...flags
    }) =>
      runServerCommand(
        { ...flags, autoBootstrapProjectFromCwd: Option.none() },
        {
          shared,
          owner: Option.getOrUndefined(owner),
          allow,
          allowFile: Option.getOrUndefined(allowFile),
          publicUrl,
          signIn: Option.getOrUndefined(signIn),
          signInClient: Option.getOrUndefined(signInClient),
          signInLasts: Option.getOrUndefined(signInLasts),
          signInWithLinks,
          signInSecretFile: Option.getOrUndefined(signInSecretFile),
          startupPresentation: "headless",
          forceAutoBootstrapProjectFromCwd: false,
        },
      ),
  ),
);
