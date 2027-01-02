import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isPeerGitProjectId,
  type PeerGitCheckoutStatus,
  type PeerGitHubInput,
  type PeerGitHubResult,
  type PeerGitService,
} from "@t3tools/contracts/peerLink";
import { cloneUrlForProtocol } from "@t3tools/shared/cloneUrl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import type * as HttpServerError from "effect/http/HttpServerError";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Socket from "effect/socket/Socket";

import * as ServerConfig from "../../config.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { prepareDestination } from "../../sourceControl/SourceControlRepositoryService.ts";
import { withSocketHeartbeat } from "../../socketHeartbeat.ts";
import { BridgeError, bridgeCommand, bridgeFailure, checkBranch, makeGit } from "./bridgeGit.ts";
import { hubDirectory, hubsRoot } from "./hubPath.ts";
import { binaryFrames, idleWatchdog, STREAM_MAX_DURATION } from "./gitPipe.ts";

export class CommonsGitHubs extends Context.Service<
  CommonsGitHubs,
  {
    readonly allocate: (input: PeerGitHubInput) => Effect.Effect<PeerGitHubResult, BridgeError>;
    readonly materialize: (
      id: ProjectId,
      branch: string,
    ) => Effect.Effect<PeerGitHubResult, BridgeError>;
    /** Compares the checkout's branch with the hub's. Reads both and changes neither. */
    readonly checkoutStatus: (
      id: ProjectId,
      branch: string,
    ) => Effect.Effect<PeerGitCheckoutStatus, BridgeError>;
    readonly stream: (
      id: ProjectId,
      service: PeerGitService,
      session: string,
      upgrade: Effect.Effect<Socket.Socket, HttpServerError.HttpServerError>,
    ) => Effect.Effect<void, BridgeError>;
  }
>()("t3/peer/gitBridge/CommonsGitHubs") {}

/** Normalize HTTPS origin URL to its `.git` form (preserving Azure `_git` URLs). */
function canonicalHttpsOrigin(url: string): string {
  const trimmed = url.replace(/\/+$/, "");
  if (!trimmed || /\/_git\//i.test(trimmed) || trimmed.endsWith(".git")) return trimmed;
  return `${trimmed}.git`;
}

function defaultFolderSlug(title: string | undefined, projectId: ProjectId): string {
  const slug = (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug && slug !== "." && slug !== ".." ? slug : projectId.slice(0, 12);
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* makeGit;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectService.ProjectService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const root = hubsRoot(path, stateDir);
  const locks = yield* KeyedLock.make<ProjectId>();
  const active = new Map<string, number>();

  const directory = Effect.fn("CommonsGitHubs.directory")(function* (id: ProjectId) {
    if (!isPeerGitProjectId(id))
      return yield* new BridgeError({
        code: "invalid_project_id",
        message: "Invalid hub project ID.",
      });
    const dir = hubDirectory(path, stateDir, id);
    for (const entry of [root, dir]) {
      if ((yield* fs.exists(entry)) && (yield* fs.lstat(entry)).type !== "Directory") {
        return yield* new BridgeError({ code: "invalid_hub", message: "Invalid hub directory." });
      }
    }
    return dir;
  });

  const metadata = Effect.fn("CommonsGitHubs.metadata")(function* (dir: string) {
    const config = yield* git(dir, ["config", "--local", "--null", "--get-regexp", "^t3bridge\\."]);
    const fields = new Map(
      config.split("\0").map((line) => {
        const split = line.indexOf("\n");
        return [line.slice(9, split), line.slice(split + 1)] as const;
      }),
    );
    const destination = fields.get("destinationpath");
    const format = fields.get("objectformat");
    if (
      !destination ||
      !format ||
      !path.isAbsolute(destination) ||
      !fields.has("createdat") ||
      (yield* git(dir, ["rev-parse", "--is-bare-repository", "--show-object-format"])) !==
        `true\n${format}`
    ) {
      return yield* new BridgeError({
        code: "invalid_hub",
        message: "This project has no valid Git bridge hub.",
      });
    }
    return {
      destination,
      format,
      repoKey: fields.get("repokey") ?? "",
      url: fields.get("canonicalurl") ?? "",
      title: fields.get("title") ?? "",
      createdAt: Number(fields.get("createdat")),
      materialized: fields.get("materialized") === "true",
    };
  });

  const destination = (value: string) =>
    prepareDestination(value).pipe(
      Effect.provideService(Path.Path, path),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.mapError(
        bridgeFailure(
          "Choose an empty or new checkout directory on the commons.",
          "destination_not_empty",
        ),
      ),
    );

  const allocate = Effect.fn("CommonsGitHubs.allocate")(
    function* (input: PeerGitHubInput) {
      const projectId = input.projectId ?? ProjectId.make(SecureRandom.uuidV4Unsafe());
      return yield* locks.withLock(
        projectId,
        Effect.gen(function* () {
          const dir = yield* directory(projectId);
          const existing = Option.getOrUndefined(
            yield* projects.getById(projectId, { includeDeleted: true }),
          );
          const normalizedUrl = input.canonicalRemoteUrl
            ? canonicalHttpsOrigin(input.canonicalRemoteUrl)
            : "";
          if (
            normalizedUrl &&
            !/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/[^\\?#\s]+$/.test(normalizedUrl)
          ) {
            return yield* new BridgeError({
              code: "invalid_origin",
              message: "Expected a credential-free HTTPS origin.",
            });
          }
          if (existing?.deletedAt !== null && existing !== undefined) {
            return yield* new BridgeError({
              code: "project_deleted",
              message:
                "This commons project was deleted. Pass a new linkedProjectId to send it again.",
            });
          }
          if (yield* fs.exists(dir)) {
            const hub = yield* metadata(dir);
            const inputRepoKey = input.repoKey ?? "";
            const identityMatches =
              hub.repoKey && inputRepoKey
                ? hub.repoKey === inputRepoKey
                : hub.repoKey === inputRepoKey && canonicalHttpsOrigin(hub.url) === normalizedUrl;
            if (!identityMatches || hub.format !== input.objectFormat) {
              return yield* new BridgeError({
                code: "identity_mismatch",
                message: "Repository identity or Git object format differs from this hub.",
              });
            }
            if (existing && existing.workspaceRoot !== hub.destination) {
              return yield* new BridgeError({
                code: "cannot_adopt",
                message: "Cannot adopt an existing project.",
              });
            }
            return { projectId, materialized: !!existing };
          }
          if (existing) {
            return yield* new BridgeError({
              code: "cannot_adopt",
              message: "Cannot adopt an existing project.",
            });
          }
          const base = (yield* settings.getSettings).addProjectBaseDirectory || "~/Projects";
          let targetPath = input.destinationPath;
          if (!targetPath) {
            const slug = defaultFolderSlug(input.title, projectId);
            const preferred = path.join(base, slug);
            targetPath = (yield* destination(preferred).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ))
              ? preferred
              : path.join(base, `${slug}-${projectId.slice(0, 8)}`);
          }
          const { destinationPath } = yield* destination(targetPath);
          yield* fs.makeDirectory(root, { recursive: true });
          const staging = path.join(root, `.tmp-${projectId}-${SecureRandom.randomHexUnsafe(6)}`);
          yield* fs.makeDirectory(staging);
          yield* Effect.gen(function* () {
            yield* git(staging, [
              "init",
              "--bare",
              "--template=",
              "--object-format=" + input.objectFormat,
              ".",
            ]);
            const values = {
              canonicalUrl: normalizedUrl,
              repoKey: input.repoKey ?? "",
              objectFormat: input.objectFormat,
              destinationPath,
              title: input.title ?? path.basename(destinationPath),
              createdAt: String(yield* Clock.currentTimeMillis),
              materialized: "false",
            };
            yield* git(staging, ["config", "core.hooksPath", "/dev/null"]);
            for (const [key, value] of Object.entries(values))
              yield* git(staging, ["config", "t3bridge." + key, value]);
            yield* fs.rename(staging, dir);
          }).pipe(
            Effect.onError(() =>
              fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore),
            ),
          );
          return { projectId, materialized: false };
        }),
      );
    },
    Effect.mapError(bridgeFailure("Could not allocate the Git hub.")),
  );

  const checkEffectiveOrigin = Effect.fn("CommonsGitHubs.checkEffectiveOrigin")(function* (
    cwd: string,
    dir: string,
  ) {
    // Check the same global URL rewrites that an ordinary fetch or push here will see.
    const { HOME, USERPROFILE, XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM } =
      yield* HostProcess.Environment;
    const env = { HOME, USERPROFILE, XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM };
    for (const extra of [[], ["--push"]]) {
      if ((yield* git(cwd, ["remote", "get-url", ...extra, "--all", "origin"], { env })) !== dir) {
        return false;
      }
    }
    return true;
  });

  const materialize = Effect.fn("CommonsGitHubs.materialize")(
    function* (projectId: ProjectId, branch: string) {
      const dir = yield* directory(projectId);
      const hub = yield* metadata(dir);
      yield* checkBranch(git, dir, branch);
      const existing = yield* projects.getById(projectId);
      if (Option.isSome(existing)) {
        if (existing.value.workspaceRoot !== hub.destination) {
          return yield* new BridgeError({
            code: "cannot_adopt",
            message: "Cannot adopt an existing project.",
          });
        }
        return { projectId, materialized: true };
      }
      yield* git(dir, ["symbolic-ref", "HEAD", "refs/heads/" + branch]);

      // Resume cleanly if a previous crash finished cloning/renaming before `projects.create`.
      const alreadyCloned = (yield* fs.exists(hub.destination))
        ? yield* checkEffectiveOrigin(hub.destination, dir).pipe(Effect.orElseSucceed(() => false))
        : false;
      let cwd = hub.destination;
      let staging: string | undefined;
      let replacedEmptyDir = false;
      let movedIntoPlace = false;
      yield* Effect.gen(function* () {
        if (!alreadyCloned) {
          const prepared = yield* destination(hub.destination);
          cwd = prepared.destinationPath;
          replacedEmptyDir = yield* fs.exists(cwd);
          staging = path.join(
            path.dirname(cwd),
            `.t3-git-bridge-checkout-${projectId}-${SecureRandom.randomHexUnsafe(6)}`,
          );
          yield* fs.makeDirectory(staging);
          yield* git(dir, [
            "clone",
            "--template=",
            "-o",
            "origin",
            "-b",
            branch,
            "--",
            dir,
            staging,
          ]);
          if (hub.url) {
            const canonical = canonicalHttpsOrigin(hub.url);
            const ssh = cloneUrlForProtocol(canonical, "ssh");
            const redirects = [canonical, ...(ssh && ssh !== canonical ? [ssh] : [])];
            for (const from of redirects) {
              yield* git(staging, ["config", "--add", `url.${dir}.insteadOf`, from]);
            }
            yield* git(staging, ["remote", "set-url", "origin", canonical]);
          }
          if (!(yield* checkEffectiveOrigin(staging, dir))) {
            return yield* new BridgeError({
              code: "origin_mismatch",
              message: "The checkout origin does not resolve to the local Git hub.",
            });
          }
          if (replacedEmptyDir && (yield* HostProcess.Platform) === "win32") {
            // Non-recursive remove fails if files appeared in cwd while the clone was running.
            yield* fs.remove(cwd, { recursive: false });
          }
          // On POSIX rename atomically replaces an empty directory and fails with ENOTEMPTY otherwise.
          yield* fs.rename(staging, cwd);
          staging = undefined;
          movedIntoPlace = true;
        }
        if (yield* fs.exists(path.join(cwd, ".gitmodules"))) {
          yield* settings.updateSettings({
            projectSettingsOverrides: { [projectId]: { worktreeSubmodules: "none" } },
          });
        }
        yield* projects.create({
          commandId: CommandId.make(SecureRandom.uuidV4Unsafe()),
          projectId,
          workspaceRoot: cwd,
          title: hub.title || path.basename(cwd),
        });
      }).pipe(
        Effect.onError(() =>
          Effect.gen(function* () {
            if (staging) yield* fs.remove(staging, { recursive: true, force: true });
            if (movedIntoPlace && Option.isNone(yield* projects.getById(projectId))) {
              yield* fs.remove(cwd, { recursive: true, force: true });
              if (replacedEmptyDir) yield* fs.makeDirectory(cwd);
            }
          }).pipe(Effect.ignore),
        ),
      );
      yield* git(dir, ["config", "t3bridge.materialized", "true"]);
      return { projectId, materialized: true };
    },
    (effect, id) => locks.withLock(id, effect),
    Effect.mapError(bridgeFailure("Could not materialize the commons checkout.")),
  );

  const checkoutStatus = Effect.fn("CommonsGitHubs.checkoutStatus")(
    function* (id: ProjectId, branch: string) {
      const dir = yield* directory(id);
      const hub = yield* metadata(dir);
      yield* checkBranch(git, dir, branch);
      const tipIn = (cwd: string) =>
        git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], {
          allowMissing: true,
        });
      // Worktrees share their branches with the checkout, so this sees what agents commit in them.
      const checkedOut = yield* tipIn(hub.destination);
      if (!checkedOut) return { unpushedCommits: null };
      const pushed = yield* tipIn(dir);
      const revisions = [checkedOut, ...(pushed ? ["^" + pushed] : [])];
      const count = yield* git(hub.destination, ["rev-list", "--count", ...revisions, "--"], {
        // A personal machine can have sent commits that the checkout never pulled. Git splits an
        // unquoted value at the path separator.
        env: {
          GIT_ALTERNATE_OBJECT_DIRECTORIES: `"${path.join(dir, "objects").replace(/["\\]/g, "\\$&")}"`,
        },
      });
      return { unpushedCommits: Number(count) };
    },
    Effect.mapError(bridgeFailure("Could not read the commons checkout.")),
  );

  const stream = Effect.fn("CommonsGitHubs.stream")(
    function* (
      id: ProjectId,
      service: PeerGitService,
      session: string,
      upgrade: Effect.Effect<Socket.Socket, HttpServerError.HttpServerError>,
    ) {
      const dir = yield* directory(id);
      const count = active.get(session) ?? 0;
      if (count >= 2)
        return yield* new BridgeError({
          code: "too_many_streams",
          message: "Too many concurrent Git streams.",
        });
      active.set(session, count + 1);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          const remaining = (active.get(session) ?? 1) - 1;
          if (remaining === 0) active.delete(session);
          else active.set(session, remaining);
        }),
      );
      yield* metadata(dir);
      const socket = withSocketHeartbeat(yield* upgrade);
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      const args =
        service === "git-receive-pack"
          ? [
              "-c",
              "receive.denyNonFastForwards=true",
              "-c",
              "receive.denyDeletes=true",
              "receive-pack",
              dir,
            ]
          : ["upload-pack", dir];
      const child = yield* spawner.spawn(bridgeCommand(dir, args));
      const lastActivity = yield* Ref.make(yield* Clock.currentTimeMillis);
      const touch = Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) => Ref.set(lastActivity, now)),
      );
      const output = Effect.gen(function* () {
        const [code] = yield* Effect.all(
          [
            child.exitCode.pipe(Effect.orElseSucceed(() => 1)),
            child.stdout.pipe(
              Stream.tap(() => touch),
              Stream.runForEach(writer.write),
            ),
            Stream.runDrain(child.stderr),
          ],
          { concurrency: "unbounded" },
        );
        yield* writer.write(
          new Socket.CloseEvent(code === 0 ? 1000 : 4000 + Math.min(999, Math.max(1, code))),
        );
      });
      // Git closes stdin as soon as it has the request. Its final status and pack can still be in stdout.
      const input = binaryFrames(reader).pipe(
        Stream.tap(() => touch),
        Stream.run(child.stdin),
        Effect.catchTags({
          PlatformError: () =>
            binaryFrames(reader).pipe(
              Stream.tap(() => touch),
              Stream.runDrain,
            ),
        }),
      );
      yield* Effect.raceFirst(Effect.raceFirst(output, input), idleWatchdog(lastActivity));
    },
    Effect.scoped,
    Effect.timeout(STREAM_MAX_DURATION),
    Effect.mapError(bridgeFailure("Git stream ended.")),
  );

  if (yield* fs.exists(root).pipe(Effect.orElseSucceed(() => false))) {
    const cutoff = (yield* Clock.currentTimeMillis) - 86400000;
    yield* fs.readDirectory(root).pipe(
      Effect.flatMap((entries) =>
        Effect.forEach(
          entries,
          Effect.fn("CommonsGitHubs.sweep")(
            function* (name) {
              const entryPath = path.join(root, name);
              const stat = yield* fs.lstat(entryPath);
              if (stat.type !== "Directory") return;
              const mtimeMs = Option.match(stat.mtime, {
                onNone: () => 0,
                onSome: (value) => DateTime.toEpochMillis(DateTime.makeUnsafe(value)),
              });
              if (name.startsWith(".tmp-")) {
                if (mtimeMs < cutoff) yield* fs.remove(entryPath, { recursive: true, force: true });
                return;
              }
              if (!name.endsWith(".git") || !isPeerGitProjectId(name.slice(0, -4))) return;
              const id = ProjectId.make(name.slice(0, -4));
              if (Option.isSome(yield* projects.getById(id))) return;
              const hub = yield* metadata(entryPath).pipe(Effect.option);
              const stale = Option.isNone(hub)
                ? mtimeMs < cutoff
                : !hub.value.materialized && hub.value.createdAt < cutoff;
              if (stale) {
                yield* fs.remove(entryPath, { recursive: true, force: true });
              }
            },
            (effect) => Effect.ignore(effect),
          ),
          { discard: true },
        ),
      ),
      Effect.ignore,
    );
  }
  return CommonsGitHubs.of({ allocate, materialize, checkoutStatus, stream });
});
export const layer = Layer.effect(CommonsGitHubs, make);
