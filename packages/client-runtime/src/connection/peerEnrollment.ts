import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { requestGuarded } from "../rpc/client.ts";
import * as EnvironmentSessions from "../state/environmentSessions.ts";
import { runEnvironmentCommand } from "../state/runtime.ts";
import * as ConnectionOnboarding from "./onboarding.ts";
import * as EnvironmentRegistry from "./registry.ts";
import {
  connectionRouteId,
  connectionRoutes,
  isPairedOverConnect,
  signsInThroughConnect,
} from "./routes.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as ConnectionWakeups from "./wakeups.ts";

const PEER_ADOPT_SCAN_COOLDOWN_MS = 30_000;
const PEER_ADOPT_FAILURE_COOLDOWN_MS = 5 * 60_000;
// Bounds background auto-adoption so linking a large fleet of worker VMs does not storm a phone.
const MAX_AUTO_ADOPTED_PEERS_PER_HUB = 20;

/**
 * Discovery is opt-in. Personal machines also require a full-access link.
 * Skips already-saved environments and respects local removal tombstones.
 */
export const adoptPeerLinkedEnvironments = Effect.fn("connection.adoptPeerLinkedEnvironments")(
  function* () {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const onboarding = yield* ConnectionOnboarding.ConnectionOnboarding;
    const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
    const sessions = yield* EnvironmentSessions.EnvironmentSessions;
    const scope = yield* Effect.scope;
    const notices = registry.peerNotices;
    const lastHubScanAt = new Map<EnvironmentId, number>();
    const failedUntil = new Map<string, number>();
    const inFlight = new Set<EnvironmentId>();
    const watchers = new Map<EnvironmentId, Fiber.Fiber<void, never>>();

    const attemptKey = (via: EnvironmentId, target: EnvironmentId) => `${via}\0${target}`;

    const syncFromHub = Effect.fn("connection.adoptPeerLinkedEnvironments.syncFromHub")(function* (
      viaEnvironmentId: EnvironmentId,
      force = false,
      restoreId?: EnvironmentId,
    ) {
      const now = yield* Clock.currentTimeMillis;
      if (
        !force &&
        now - (lastHubScanAt.get(viaEnvironmentId) ?? 0) < PEER_ADOPT_SCAN_COOLDOWN_MS
      ) {
        return;
      }
      lastHubScanAt.set(viaEnvironmentId, now);
      const generation = yield* registry.relayGeneration;
      const canScan = yield* registry
        .run(
          viaEnvironmentId,
          Effect.gen(function* () {
            const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
            const prepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
            return (
              prepared?.descriptor?.capabilities.commonsEnrollment === true &&
              prepared.descriptor.commons !== true
            );
          }),
        )
        .pipe(Effect.orElseSucceed(() => false));
      if (!canScan) return;
      if (
        !(yield* Effect.isSuccess(
          sessions.authorize(viaEnvironmentId, WS_METHODS.peerLinksPairClient, {}),
        ))
      )
        return;
      const listed = yield* registry
        .run(viaEnvironmentId, requestGuarded(WS_METHODS.peerLinksList, { enrollmentOnly: true }))
        .pipe(Effect.option);
      if (Option.isNone(listed)) return;
      const saved = yield* SubscriptionRef.get(registry.entries);
      if (generation !== (yield* registry.relayGeneration)) return;
      const candidates = listed.value.enrollmentCandidates ?? [];
      if (notices)
        yield* SubscriptionRef.update(notices, (rows) =>
          rows.filter(
            (row) =>
              row.via !== viaEnvironmentId ||
              row.status === "added" ||
              candidates.some(
                (link) => link.environmentId === row.environmentId && link.enrollDevices,
              ),
          ),
        );
      let attempted = 0;
      for (const link of candidates) {
        if (restoreId && restoreId !== link.environmentId) continue;
        if (attempted >= MAX_AUTO_ADOPTED_PEERS_PER_HUB) break;
        if (
          link.enrollDevices !== true ||
          link.urls.length === 0 ||
          saved.has(link.environmentId) ||
          inFlight.has(link.environmentId)
        ) {
          continue;
        }
        const key = attemptKey(viaEnvironmentId, link.environmentId);
        const restore = restoreId === link.environmentId;
        if (!restore && (failedUntil.get(key) ?? 0) > now) continue;
        const source = saved.get(viaEnvironmentId)?.target.label;
        if (!source) continue;
        const notify = (status: "added" | "removed") =>
          notices
            ? SubscriptionRef.update(notices, (rows) => {
                if (
                  status === "removed" &&
                  rows.some(
                    (row) =>
                      row.via === viaEnvironmentId &&
                      row.environmentId === link.environmentId &&
                      row.status !== "added",
                  )
                )
                  return rows;
                return [
                  ...rows.filter(
                    (row) =>
                      row.environmentId !== link.environmentId ||
                      (status === "removed" && row.via !== viaEnvironmentId),
                  ),
                  {
                    environmentId: link.environmentId,
                    via: viaEnvironmentId,
                    label: link.label,
                    source,
                    status,
                  },
                ];
              })
            : Effect.void;
        if (
          !restore &&
          registry.isRemoved !== undefined &&
          (yield* registry.isRemoved(link.environmentId))
        ) {
          if (link.urls.some(ConnectionOnboarding.trustedEnrollmentAddress))
            yield* notify("removed");
          continue;
        }
        if (inFlight.has(link.environmentId)) continue;
        attempted++;
        inFlight.add(link.environmentId);
        yield* Effect.gen(function* () {
          // Probe reachability before asking the hub to mint a one-time pairing credential.
          let reachableUrl: string | undefined;
          for (const url of link.urls) {
            if (!ConnectionOnboarding.trustedEnrollmentAddress(url)) continue;
            const descriptor = yield* onboarding.describe(url);
            if (
              descriptor?.environmentId === link.environmentId &&
              (descriptor.commons === true || link.access === "full-access") &&
              descriptor.capabilities.commonsEnrollment === true
            ) {
              reachableUrl = url;
              break;
            }
          }
          if (reachableUrl === undefined) {
            failedUntil.set(key, (yield* Clock.currentTimeMillis) + PEER_ADOPT_FAILURE_COOLDOWN_MS);
            return;
          }
          const paired = yield* runEnvironmentCommand(
            viaEnvironmentId,
            Effect.gen(function* () {
              const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
              const prepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
              const entry = (yield* SubscriptionRef.get(registry.entries)).get(viaEnvironmentId);
              if (!prepared || !entry?.enabled || generation !== (yield* registry.relayGeneration))
                return null;
              const active = connectionRoutes(entry).find(
                (route) => connectionRouteId(route.target) === connectionRouteId(prepared.target),
              );
              if (!active) return null;
              const overConnect = signsInThroughConnect(active) || isPairedOverConnect(active);
              const result = yield* requestGuarded(WS_METHODS.peerLinksPairClient, {
                environmentId: link.environmentId,
              });
              return { ...result, overConnect };
            }),
          ).pipe(Effect.option);
          if (Option.isNone(paired) || paired.value?.type !== "credential") {
            failedUntil.set(key, (yield* Clock.currentTimeMillis) + PEER_ADOPT_FAILURE_COOLDOWN_MS);
            return;
          }
          const registered = yield* onboarding
            .registerPairing({
              host: reachableUrl,
              pairingCode: paired.value.credential,
              expectedEnvironmentId: link.environmentId,
              adoptPeer: {
                generation,
                overConnect: paired.value.overConnect,
                fullAccess: link.access === "full-access",
                restore,
              },
            })
            .pipe(Effect.result);
          if (registered._tag === "Failure") {
            failedUntil.set(key, (yield* Clock.currentTimeMillis) + PEER_ADOPT_FAILURE_COOLDOWN_MS);
          } else {
            failedUntil.delete(key);
            if (generation === (yield* registry.relayGeneration)) yield* notify("added");
          }
        }).pipe(Effect.ensuring(Effect.sync(() => inFlight.delete(link.environmentId))));
      }
    });

    if (notices)
      yield* SubscriptionRef.changes(notices).pipe(
        Stream.runForEach((rows) =>
          Effect.gen(function* () {
            for (const row of rows) {
              if (
                row.status !== "requested" ||
                !(yield* SubscriptionRef.get(notices)).includes(row)
              )
                continue;
              yield* syncFromHub(row.via, true, row.environmentId);
              yield* SubscriptionRef.update(notices, (current) =>
                current.map((r) => (r === row ? { ...r, status: "failed" as const } : r)),
              );
            }
          }),
        ),
        Effect.forkIn(scope),
      );

    const watchEnvironment = Effect.fn("connection.adoptPeerLinkedEnvironments.watchEnvironment")(
      function* (environmentId: EnvironmentId) {
        let wasConnected = false;
        yield* registry.stateChanges(environmentId).pipe(
          Stream.runForEach((state) => {
            const isConnected = state.phase === "connected";
            if (isConnected && !wasConnected) {
              wasConnected = true;
              return syncFromHub(environmentId, true).pipe(Effect.forkIn(scope), Effect.asVoid);
            }
            if (!isConnected) wasConnected = false;
            return Effect.void;
          }),
        );
      },
      (effect) => Effect.ignore(effect),
    );

    yield* Stream.merge(
      wakeups.changes,
      Stream.tick("2 minutes").pipe(Stream.map(() => "application-focused" as const)),
    ).pipe(
      Stream.runForEach((reason) => {
        if (reason === "network-changed") {
          failedUntil.clear();
        }
        if (
          !ConnectionWakeups.shouldRelistAccountAfterWakeup(reason) &&
          reason !== "application-active-probe" &&
          reason !== "network-changed"
        ) {
          return Effect.void;
        }
        return Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(registry.entries);
          for (const [id, entry] of current) {
            if (!entry.enabled) continue;
            yield* syncFromHub(id, reason === "network-changed").pipe(Effect.forkIn(scope));
          }
        });
      }),
      Effect.forkIn(scope),
    );

    yield* SubscriptionRef.changes(registry.entries).pipe(
      Stream.runForEach((current) =>
        Effect.gen(function* () {
          for (const [id, fiber] of watchers) {
            const entry = current.get(id);
            if (entry === undefined || !entry.enabled) {
              watchers.delete(id);
              lastHubScanAt.delete(id);
              yield* Fiber.interrupt(fiber);
            }
          }
          for (const [id, entry] of current) {
            if (!entry.enabled || watchers.has(id)) continue;
            const fiber = yield* watchEnvironment(id).pipe(Effect.forkIn(scope));
            watchers.set(id, fiber);
          }
        }),
      ),
    );
  },
);
