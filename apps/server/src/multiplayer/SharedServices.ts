import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type MemberId,
  MultiplayerError,
  type SharedService,
  type SharedServiceOutput,
} from "@t3tools/contracts/multiplayer";
import { runAs } from "@t3tools/shared/executionIdentity";
import { projectScriptRuntimeEnv, resolveProjectScripts } from "@t3tools/shared/projectScripts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";

const RETAINED_OUTPUT = 200_000;

type Command = { readonly scriptId: string } | { readonly command: string };

interface Running {
  readonly lock: Semaphore.Semaphore;
  readonly output: PubSub.PubSub<{ readonly from: number; readonly text: string }>;
  state: SharedService | undefined;
  startedWith: { readonly threadId: ThreadId; readonly run: Command } | undefined;
  scope: Scope.Closeable | undefined;
  retained: string;
  /** Characters written since the server started, so a late reader neither misses nor repeats. */
  written: number;
}

export class SharedServices extends Context.Service<
  SharedServices,
  {
    readonly list: () => ReadonlyArray<SharedService>;
    /** Starts it in the thread's checkout, and returns its id. */
    readonly start: (
      threadId: ThreadId,
      run: Command,
      startedBy: MemberId,
    ) => Effect.Effect<string, MultiplayerError>;
    readonly restart: (id: string, startedBy: MemberId) => Effect.Effect<void, MultiplayerError>;
    readonly stop: (id: string) => Effect.Effect<void>;
    readonly dismiss: (id: string) => Effect.Effect<void>;
    readonly output: (id: string) => Stream.Stream<SharedServiceOutput>;
  }
>()("t3/multiplayer/SharedServices") {}

/** Commands anyone can start, read and stop, one of each per checkout. They belong to the project, not to a person. */
export const layer = Layer.effect(
  SharedServices,
  Effect.gen(function* () {
    const store = yield* MultiplayerStore.MultiplayerStore;
    const projects = yield* ProjectService.ProjectService;
    const threads = yield* ProjectionStore.ProjectionStoreV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const layerScope = yield* Effect.scope;
    const services = new Map<string, Running>();

    const entryOf = Effect.fnUntraced(function* (key: string) {
      const known = services.get(key);
      if (known !== undefined) return known;
      const entry: Running = {
        lock: Semaphore.makeUnsafe(1),
        output: yield* PubSub.unbounded<{ readonly from: number; readonly text: string }>(),
        state: undefined,
        startedWith: undefined,
        scope: undefined,
        retained: "",
        written: 0,
      };
      // Someone else may have asked for it meanwhile.
      const raced = services.get(key);
      if (raced !== undefined) return raced;
      services.set(key, entry);
      return entry;
    });

    const append = (entry: Running, text: string) =>
      Effect.suspend(() => {
        const from = entry.written;
        entry.written += text.length;
        entry.retained = `${entry.retained}${text}`.slice(-RETAINED_OUTPUT);
        return PubSub.publish(entry.output, { from, text });
      });

    const start: SharedServices["Service"]["start"] = Effect.fn("SharedServices.start")(
      function* (threadId, run, startedBy) {
        const fail = (detail: string) => new MultiplayerError({ detail });
        const thread = yield* threads
          .getThread(threadId)
          .pipe(Effect.mapError(() => fail("Could not read the conversation.")));
        const project = yield* projects.getById(thread.projectId).pipe(
          Effect.map(Option.getOrUndefined),
          Effect.mapError(() => fail("Could not read the project.")),
        );
        if (project === undefined) return yield* fail("That project no longer exists.");
        const cwd = thread.worktreePath ?? project.workspaceRoot;
        let command: { readonly name: string; readonly command: string };
        if ("command" in run) command = { name: run.command, command: run.command };
        else {
          const current = yield* settings.getSettings.pipe(
            Effect.mapError(() => fail("Could not read the project's actions.")),
          );
          const script = resolveProjectScripts(current, project).find(
            (candidate) => candidate.id === run.scriptId,
          );
          if (script === undefined) return yield* fail("That action no longer exists.");
          command = script;
        }
        const scriptId = "scriptId" in run ? run.scriptId : null;
        const id = [
          scriptId === null ? "command" : "action",
          scriptId ?? command.command,
          cwd,
        ].join(":");
        const entry = yield* entryOf(id);
        yield* entry.lock.withPermit(
          Effect.gen(function* () {
            if (entry.state?.status === "running") return;
            if (entry.scope !== undefined) yield* Scope.close(entry.scope, Exit.void);
            entry.scope = undefined;
            const scope = yield* Scope.fork(layerScope);
            yield* append(entry, `${entry.retained === "" ? "" : "\r\n"}$ ${command.command}\r\n`);
            const handle = yield* spawner
              .spawn(
                ChildProcess.make("bash", ["-c", command.command], {
                  cwd,
                  env: projectScriptRuntimeEnv({
                    project: { cwd: project.workspaceRoot },
                    worktreePath: thread.worktreePath,
                  }),
                  extendEnv: true,
                  stdin: "ignore",
                  detached: true,
                }),
              )
              .pipe(
                Scope.provide(scope),
                runAs(store.servicesAccount),
                Effect.tapError(() => Scope.close(scope, Exit.void)),
                Effect.mapError((cause) =>
                  fail(`Could not start ${command.name}: ${cause.message}`),
                ),
              );
            entry.scope = scope;
            const state: SharedService = {
              id,
              projectId: thread.projectId,
              scriptId,
              name: command.name,
              cwd,
              status: "running",
              exitCode: null,
              startedBy,
              startedAt: DateTime.formatIso(yield* DateTime.now),
            };
            entry.state = state;
            entry.startedWith = { threadId, run };
            yield* handle.all.pipe(
              Stream.decodeText(),
              Stream.runForEach((text) => append(entry, text)),
              Effect.ignore,
              Effect.andThen(handle.exitCode),
              Effect.match({ onFailure: () => null, onSuccess: (code) => Number(code) }),
              Effect.flatMap((exitCode) => {
                if (entry.state !== state) return Effect.void;
                entry.state = { ...state, status: "exited", exitCode };
                return store.peopleChanged;
              }),
              Effect.forkIn(scope),
            );
            yield* store.peopleChanged;
          }),
        );
        return id;
      },
    );

    const stop = Effect.fn("SharedServices.stop")(function* (id: string) {
      const entry = services.get(id);
      if (entry === undefined) return;
      yield* entry.lock.withPermit(
        Effect.gen(function* () {
          const { state, scope } = entry;
          if (state?.status !== "running" || scope === undefined) return;
          entry.state = { ...state, status: "exited", exitCode: null };
          entry.scope = undefined;
          yield* Scope.close(scope, Exit.void);
          yield* append(entry, "\r\n[stopped]\r\n");
          yield* store.peopleChanged;
        }),
      );
    });

    return SharedServices.of({
      list: () => [...services.values()].flatMap((entry) => entry.state ?? []),
      start,
      restart: Effect.fn("SharedServices.restart")(function* (id, startedBy) {
        const again = services.get(id)?.startedWith;
        if (again === undefined) {
          return yield* new MultiplayerError({ detail: "That is no longer on the list." });
        }
        yield* start(again.threadId, again.run, startedBy);
      }),
      stop,
      dismiss: Effect.fn("SharedServices.dismiss")(function* (id) {
        const entry = services.get(id);
        if (entry === undefined || entry.state?.status === "running") return;
        services.delete(id);
        yield* store.peopleChanged;
      }),
      output: (id) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const entry = services.get(id);
            if (entry === undefined) return Stream.empty;
            const live = yield* PubSub.subscribe(entry.output);
            const end = entry.written;
            return Stream.concat(
              Stream.succeed({ replace: true, text: entry.retained }),
              Stream.fromSubscription(live).pipe(
                Stream.filter((chunk) => chunk.from >= end),
                Stream.map((chunk) => ({ replace: false, text: chunk.text })),
              ),
            );
          }),
        ),
    });
  }),
);
