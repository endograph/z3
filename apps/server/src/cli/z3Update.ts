import * as HostProcess from "@t3tools/shared/HostProcess";
import { ProcessRunner } from "../processRunner.ts";
import * as NodeSqlite from "node:sqlite";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as CliError from "effect/cli/CliError";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import * as SqlClient from "effect/sql/SqlClient";

import { SessionStore } from "../auth/SessionStore.ts";
import * as BootService from "../cloud/bootService.ts";
import { repointLaunchers } from "../cloud/serviceLauncherClient.ts";
import { releaseVersion } from "../cliVersion.ts";
import { ManagedPolicy } from "../policy/ManagedPolicy.ts";
import { managedUpdateMirror, managedUpdateRefusal } from "../policy/managedUpdates.ts";
import { holdServerOwnershipLock } from "../serverOwnership.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { compareExactServiceVersions, SERVICE_STATE_FILE } from "../cloud/serviceProtocol.ts";
import { readRelease } from "../cloud/z3Release.ts";
import * as ServerConfig from "../config.ts";
import * as SignInRecords from "../multiplayer/signInRecords.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { readServiceState } from "../serviceLauncher.ts";

const refuse = (userMessage: string) => new CliError.UserError({ cause: userMessage, userMessage });

export const runZ3Update = Effect.fn("cli.z3Update")(function* (
  config: ServerConfig.ServerConfig["Service"],
  action: "when-idle" | "interrupt" | "cancel" | undefined,
) {
  const live = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
  if (Option.isNone(live) || !live.value.serviceManaged || !live.value.z3Version) {
    return yield* refuse(
      "Start the Z3 service or use t3 update --repair for a stopped personal service. A bundled server updates with its Mac app.",
    );
  }
  const url = new URL("/ws", live.value.origin);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    return yield* refuse("Use the owner’s app to update a server without a loopback listener.");
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  url.protocol = "ws:";
  const version =
    action === "cancel"
      ? "waiting"
      : (yield* readRelease().pipe(Effect.mapError((error) => refuse(error.message)))).version;
  if (action !== "cancel" && compareExactServiceVersions(version, live.value.z3Version) <= 0)
    return yield* Console.log("Z3 is up to date.");
  if (action !== "cancel") yield* Console.log(`Z3 ${live.value.z3Version} → ${version}`);
  const result = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    if ((yield* sql`SELECT 1 FROM shared_environment LIMIT 1`).length > 0) {
      return yield* refuse("Use the owner’s signed-in app to update a commons.");
    }
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore;
    return yield* Effect.acquireUseRelease(
      auth.issueSession({
        scopes: [AuthEnvironmentMaintainScope],
        subject: "cli",
        label: "Z3 update",
        ttl: Duration.minutes(5),
      }),
      (session) =>
        Effect.gen(function* () {
          yield* SignInRecords.admitHostSession(session.sessionId);
          // Keep the short-lived credential only while this CLI is waiting for the server.
          const renew = Effect.gen(function* () {
            yield* Effect.sleep("2 minutes");
            const expiry = DateTime.add(yield* DateTime.now, { minutes: 5 });
            const extended = yield* sessions.extend(session.sessionId, expiry, Duration.minutes(1));
            if (Option.isNone(extended)) return yield* refuse("The Z3 update session ended.");
          }).pipe(Effect.forever);
          const protocol = RpcClient.layerProtocolSocket().pipe(
            Layer.provide(
              Socket.layerWebSocket(url.toString(), {
                headers: { authorization: `Bearer ${session.token}` },
              }).pipe(Layer.provide(NodeWS.layerWebSocketConstructor)),
            ),
            Layer.provide(RpcSerialization.layerJson),
          );
          return yield* Effect.gen(function* () {
            const client = yield* RpcClient.make(WsRpcGroup);
            return yield* client[WS_METHODS.serverUpdateServer]({
              targetVersion: version,
              ...(action ? { z3Action: action } : {}),
            });
          }).pipe(
            Effect.scoped,
            Effect.provide(protocol),
            Effect.mapError((error) =>
              refuse(error._tag === "ServerSelfUpdateError" ? error.reason : error.message),
            ),
            Effect.raceFirst(renew),
          );
        }),
      (session) => auth.revokeSession(session.sessionId).pipe(Effect.ignore({ log: true })),
    );
  }).pipe(
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(ServerConfig.layer(config)),
      ),
    ),
  );
  if (!result.updateId) return yield* Console.log("Update decision accepted.");
  const statePath = (yield* Path.Path).join(config.baseDir, "runtime", SERVICE_STATE_FILE);
  yield* Console.log("Restarting Z3 and checking the result…");
  yield* Effect.gen(function* () {
    while (true) {
      const state = yield* Effect.tryPromise({
        try: () => readServiceState(statePath),
        catch: () => refuse("Cannot read the Z3 service state."),
      }).pipe(Effect.option);
      const update = Option.getOrUndefined(state)?.update;
      if (update && update.id === result.updateId) {
        if (update.status === "committed") {
          const now = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
          if (Option.isSome(now) && now.value.z3Version === version)
            return yield* Console.log(`Installed Z3 ${version}.`);
          yield* Effect.sleep("1 second");
          continue;
        }
        if (update.status !== "pending")
          return yield* refuse(`Z3 update ${update.status}. ${update.reason ?? ""}`);
      }
      yield* Effect.sleep("1 second");
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: "32 minutes",
      orElse: () => Effect.fail(refuse("Could not confirm the restart. Check t3 service status.")),
    }),
  );
});

export const repairZ3Service = Effect.fn("cli.repairZ3Service")(function* (
  config: ServerConfig.ServerConfig["Service"],
) {
  const { baseDir, logsDir, dbPath, serverRuntimeStatePath } = config;
  const { document } = yield* ManagedPolicy;
  const denied = managedUpdateRefusal(document, "stable");
  if (denied) return yield* refuse(denied);
  if (managedUpdateMirror(document) || config.devUrl)
    return yield* refuse("Repair requires a personal Z3 service using public releases.");
  const { version } = yield* readRelease().pipe(Effect.mapError((error) => refuse(error.message)));
  const service = yield* BootService.make({ baseDir, logsDir, cliVersion: version });
  const status = yield* service.status;
  if (
    !status.installed ||
    !status.installedBaseDir ||
    status.otherBaseDir ||
    !status.installedVersion
  )
    return yield* refuse("Repair requires the installed Z3 service for this home.");
  // The normal status report also describes a crash-looping systemd unit as stopped.
  const mac = (yield* HostProcess.Platform) === "darwin";
  const stop = mac
    ? `launchctl bootout gui/$(id -u)/${BootService.BOOT_SERVICE_LAUNCHD_LABEL}`
    : `systemctl --user stop ${BootService.BOOT_SERVICE_UNIT_FILE}`;
  const stopped = refuse(
    `Repair requires a stopped Z3 service. Wait for work to finish, run ${stop} and retry without uninstalling.`,
  );
  if (
    !status.problems?.includes("service-stopped") ||
    status.problems.includes("user-manager-unavailable") ||
    Option.isSome(yield* readLiveServerRuntimeState(serverRuntimeStatePath))
  )
    return yield* stopped;
  if (
    [releaseVersion, status.installedVersion].some(
      (v) => compareExactServiceVersions(version, v) < 0,
    )
  )
    return yield* refuse("Repair cannot downgrade Z3.");

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* holdServerOwnershipLock(serverRuntimeStatePath);
  const runner = yield* ProcessRunner;
  const probe = yield* runner
    .run({
      command: mac ? "launchctl" : "systemctl",
      args: mac
        ? ["print", `gui/${yield* HostProcess.UserId}/${BootService.BOOT_SERVICE_LAUNCHD_LABEL}`]
        : ["--user", "is-active", BootService.BOOT_SERVICE_UNIT_FILE],
      timeout: Duration.seconds(5),
    })
    .pipe(Effect.mapError(() => stopped));
  if (
    mac
      ? probe.code !== 113
      : probe.code !== 3 || !["inactive", "failed"].includes(probe.stdout.trim())
  )
    return yield* stopped;
  const db = yield* Effect.acquireRelease(
    Effect.try({
      try: () => new NodeSqlite.DatabaseSync(dbPath, { readOnly: true }),
      catch: () => refuse("Cannot open the existing Z3 database for backup."),
    }),
    (source) => Effect.sync(() => source.close()),
  );
  const shared = yield* Effect.try({
    try: () => db.prepare("SELECT 1 FROM shared_environment LIMIT 1").get(),
    catch: () => refuse("Cannot verify this is a personal Z3 service."),
  });
  if (shared) return yield* refuse("A commons needs owner-supervised recovery.");
  const folder = yield* fs.makeTempDirectory({ directory: baseDir, prefix: "before-repair-" });
  const backup = path.join(folder, path.basename(dbPath));
  yield* Effect.tryPromise({
    try: () => NodeSqlite.backup(db, backup),
    catch: () => refuse("Cannot back up the Z3 database. Nothing was installed."),
  });
  yield* Console.log(`Saved the database to ${backup}.`);
  yield* service.install({ start: false });
  yield* repointLaunchers({ baseDir, targetVersion: version });
  yield* Console.log(`Installed Z3 ${version}. Run t3 service restart for this home when ready.`);
}, Effect.scoped);
