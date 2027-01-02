import { ServerSelfUpdateError, type Z3UpdateStatus } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";

export const makeGate = Effect.fn("UpdateGate.make")(function* () {
  const status = yield* SubscriptionRef.make<Z3UpdateStatus>({ phase: "idle" });
  let latest: string | undefined;
  const foundRelease = (version: string) =>
    SubscriptionRef.update(status, (state) => {
      latest = version;
      return state.phase === "idle" && state.latest !== version
        ? { ...state, latest: version }
        : state;
    });
  let closed: Deferred.Deferred<void> | undefined;
  let admitted = 0;
  let terminals: Effect.Effect<number> | undefined;
  let waiting: Deferred.Deferred<"cancel" | "interrupt"> | undefined;

  const admit = <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask((restore): Effect.Effect<A, E, R> => {
      if (closed) return restore(Deferred.await(closed).pipe(Effect.andThen(admit(work))));
      admitted++;
      return restore(work).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            admitted--;
          }),
        ),
      );
    });

  const reopen = Effect.gen(function* () {
    const previous = closed;
    closed = undefined;
    waiting = undefined;
    if (previous) yield* Deferred.succeed(previous, undefined);
    yield* SubscriptionRef.update(status, () => ({
      phase: "idle" as const,
      ...(latest ? { latest } : {}),
    }));
  });

  const decide = Effect.fn("UpdateGate.decide")(function* (
    action: "interrupt" | "cancel",
    version: string,
  ) {
    const current = yield* SubscriptionRef.get(status);
    if (
      current.phase !== "waiting" ||
      !waiting ||
      current.latest !== version ||
      !(yield* Deferred.succeed(waiting, action))
    ) {
      return yield* new ServerSelfUpdateError({ reason: "This update is no longer waiting." });
    }
  });

  const reserve = Effect.fn("UpdateGate.reserve")(function* (
    sql: SqlClient.SqlClient,
    version: string,
    mode: "when-idle" | "interrupt" | undefined,
    revalidate?: Effect.Effect<void, ServerSelfUpdateError>,
  ) {
    // KeepAwake imports thread management, which reaches this gate through the terminal manager.
    const { hasProviderWork } = yield* Effect.promise(() => import("../background/KeepAwake.ts"));
    const decision = yield* Deferred.make<"cancel" | "interrupt">();
    let interrupt = mode === "interrupt";
    if (closed || waiting)
      return yield* new ServerSelfUpdateError({ reason: "An update is already in progress." });
    let checkAgain = false;
    waiting = decision;
    while (true) {
      const latch = yield* Deferred.make<void>();
      closed = latch;
      const inFlight = admitted;
      if (terminals === undefined)
        return yield* new ServerSelfUpdateError({ reason: "Cannot check terminal activity." });
      const open = yield* terminals;
      const busy = yield* hasProviderWork.pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(
          (cause) =>
            new ServerSelfUpdateError({ reason: "Cannot check provider activity.", cause }),
        ),
      );
      const [work] = yield* sql<{ jobs: number }>`
        SELECT
          (SELECT count(*) FROM orchestration_v2_projection_nodes AS node
            JOIN orchestration_v2_projection_threads AS owner ON owner.thread_id=node.thread_id
            WHERE node.status IN ('pending','starting','running','waiting') AND node.kind='root_turn'
              AND node.run_id IS NULL AND owner.deleted_at IS NULL AND owner.archived_at IS NULL)
          + (SELECT count(*) FROM orchestration_v2_effect_outbox WHERE status IN ('pending','running'))
          + (SELECT count(*) FROM workflow_runs AS r WHERE r.status='running'
            OR (r.status='waiting' AND EXISTS (
              SELECT 1 FROM workflow_steps AS s WHERE s.run_id=r.run_id AND s.status='running' AND s.kind='step'
            ))) AS jobs
      `.pipe(
        Effect.mapError(
          (cause) => new ServerSelfUpdateError({ reason: "Cannot check running work.", cause }),
        ),
      );
      if (!work) return yield* new ServerSelfUpdateError({ reason: "Cannot check running work." });
      if (yield* Deferred.isDone(decision)) {
        if ((yield* Deferred.await(decision)) === "cancel")
          return yield* new ServerSelfUpdateError({
            reason: "Update cancelled. The server is still running.",
          });
        interrupt = true;
      }
      if (interrupt || (inFlight === 0 && admitted === 0 && !busy && open + work.jobs === 0)) {
        if (checkAgain && revalidate) {
          // Never hold new work behind a network request. Check for new work again afterwards.
          closed = undefined;
          yield* Deferred.succeed(latch, undefined);
          yield* revalidate;
          checkAgain = false;
          continue;
        }
        waiting = undefined;
        yield* SubscriptionRef.set(status, { phase: "installing", latest: version });
        return;
      }
      if (mode !== "when-idle")
        return yield* new ServerSelfUpdateError({
          reason:
            "Z3 is busy. Finish active work and close open terminals on that machine before updating. No work was interrupted.",
        });
      closed = undefined;
      yield* Deferred.succeed(latch, undefined);
      if ((yield* SubscriptionRef.get(status)).phase !== "waiting")
        yield* SubscriptionRef.set(status, { phase: "waiting", latest: version });
      checkAgain = true;
      const choice = yield* Deferred.await(decision).pipe(
        Effect.timeoutOrElse({
          duration: "5 seconds",
          orElse: () => Effect.succeed("retry" as const),
        }),
      );
      if (choice === "cancel")
        return yield* new ServerSelfUpdateError({
          reason: "Update cancelled. The server is still running.",
        });
      interrupt = choice === "interrupt";
    }
  });
  return {
    status,
    foundRelease,
    admit,
    reserve,
    decide,
    reopen,
    registerTerminals: (read: Effect.Effect<number>) => {
      terminals = read;
    },
  };
});

export class UpdateGate extends Context.Reference<
  Effect.Success<ReturnType<typeof makeGate>> | undefined
>("z3/UpdateGate", { defaultValue: () => undefined }) {}
