import * as NodeUtil from "node:util";

import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { hasFeature } from "@t3tools/shared/distribution";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { formatHostForUrl } from "@t3tools/shared/hostClassification";
import { PosixProbeTimeoutStart } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CliError from "effect/cli/CliError";

import packageJson from "../package.json" with { type: "json" };
import { pointServicePathAtRuntime, resolveLauncherPath } from "./cloud/pinnedRuntime.ts";
import * as ServerConfig from "./config.ts";
import { isCommons } from "./multiplayer/isCommons.ts";
import { fixPath } from "./os-jank.ts";
import * as ProcessLauncher from "./process/ProcessLauncher.ts";
import * as SpawnWorker from "./process/SpawnWorker.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as ServerOwnership from "./serverOwnership.ts";

const layerServer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    // Before anything opens the database: one server per T3 home.
    const ownership = yield* ServerOwnership.acquireServerOwnership(config.serverRuntimeStatePath);
    yield* ServerOwnership.claimServerOwnerMachine(config.serverRuntimeStatePath);

    // A single telemetry setting cannot represent everyone's choice in a commons.
    if (isCommons(config.dbPath)) {
      (yield* HostProcess.Environment).T3CODE_TELEMETRY_ENABLED = "false";
    }

    // Keep the marker after shutdown. SSH pairs through this server's CLI, never the stock archive.
    if (!hasFeature("serverUpdates")) {
      const executable = yield* HostProcess.ExecutablePath;
      const script = (yield* HostProcess.IsExecutable) ? "" : (yield* HostProcess.Arguments)[1];
      yield* writeFileStringAtomically({
        filePath: (yield* Path.Path).join(config.stateDir, "z3-server"),
        contents: `${process.pid}\n${executable}\n${script ?? ""}\n`,
      });
    }

    // fixPath rewrites PATH, so pin the launcher the shell chose before it does.
    const invokedAs = (yield* resolveLauncherPath) ?? (yield* HostProcess.InvokedAs);
    // Before fixPath: its login shell probe inherits PATH.
    yield* pointServicePathAtRuntime(config.baseDir, packageJson.version);
    // The login shell runs while the application's modules load. Nothing in the application may be
    // built before both finish: its services copy the environment.
    const modulesLoaded = yield* Deferred.make<void>();
    const [, { layerApplication }] = yield* Effect.all(
      [
        fixPath({ shellEnvironmentPrepared: config.shellEnvironmentPrepared }).pipe(
          Effect.provideService(PosixProbeTimeoutStart, Deferred.await(modulesLoaded)),
        ),
        Effect.promise(() => import("./server.ts")).pipe(
          Effect.tap(() => Deferred.succeed(modulesLoaded, undefined)),
        ),
      ],
      { concurrency: 2 },
    );
    return layerApplication.pipe(
      Layer.provide(Layer.succeed(HostProcess.InvokedAs, invokedAs)),
      Layer.provide(Layer.succeed(ServerOwnership.ServerOwnership, ownership)),
    );
  }),
).pipe(Layer.provide(ProcessRunner.layer));

export const runServer = Layer.launch(
  layerServer.pipe(
    // For the application's layers whose spawner requirement is not met by one of them.
    Layer.provide(ProcessLauncher.layerServer.pipe(Layer.provide(SpawnWorker.layerServer))),
  ),
).pipe(
  // Its own message is empty; the system error under it has the address and the reason.
  Effect.catchTags({
    ServeError: (error) => {
      const { address, code, errno, hostname, port } = error.cause as NodeJS.ErrnoException &
        Partial<Record<"address" | "hostname" | "port", string | number>>;
      const host = address ?? hostname;
      const at = port === undefined ? host : `${formatHostForUrl(String(host))}:${port}`;
      const reason = errno ? ` on ${at}: ${NodeUtil.getSystemErrorMessage(errno)} (${code})` : "";
      return new CliError.UserError({
        cause: error,
        userMessage: `Could not start the server${reason}. Choose another address with --port or --host.`,
      });
    },
  }),
);
