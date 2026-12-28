import { OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { ExecutionIdentity } from "@t3tools/shared/executionIdentity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";

type Service = ProviderAuthService.ProviderAuthService["Service"];

/**
 * In a shared environment each person signs in for themselves: the same sign-in runs as that
 * person, so the provider's own CLI keeps the login in their folder. Where T3 Code itself keeps the
 * login, only the owner can sign in, and only the owner can use it.
 */
export const layer = Layer.effect(
  ProviderAuthService.ProviderAuthService,
  Effect.gen(function* () {
    const environment = yield* ProviderAuthService.ProviderAuthService;
    const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    // Orchestration also runs without provider snapshots, where the instance's own have to do.
    const providers = Option.getOrUndefined(
      yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
    );
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const people = new Map<string, Service>();
    const creating = yield* Semaphore.make(1);

    // Everything below runs in the caller's fiber, and so as the caller.
    const makeFor = Effect.fn("MemberProviderAuth.makeFor")(function* (memberId: string) {
      const controllers = new WeakMap<ProviderInstance, ProviderAuthController>();
      const making = yield* Semaphore.make(1);

      const snapshotFor = ({ instanceId, snapshot }: ProviderInstance) => {
        if (providers === undefined) return snapshot;
        const own = (listed: ReadonlyArray<ServerProvider>) =>
          listed.find((provider) => provider.instanceId === instanceId);
        return {
          ...snapshot,
          getSnapshot: providers.getProviders.pipe(
            Effect.map(own),
            Effect.filterOrElse(
              (provider) => provider !== undefined,
              () => snapshot.getSnapshot,
            ),
          ),
          streamChanges: providers.streamChanges.pipe(
            Stream.map(own),
            Stream.filter((provider) => provider !== undefined),
          ),
        };
      };
      const controllerFor = Effect.fnUntraced(function* (instance: ProviderInstance) {
        const known = controllers.get(instance);
        if (known !== undefined || instance.makePersonalAuth === undefined) return known;
        const made = yield* instance.makePersonalAuth(
          (instance.invalidateCaches ?? Effect.void).pipe(
            Effect.andThen(providers?.refreshUsageLimits(instance.instanceId) ?? Effect.void),
            Effect.ignoreCause({ log: true }),
          ),
        );
        const controller: ProviderAuthController = {
          ...made,
          // Every instance of a program finds the one login in this person's home.
          credentialBinding: { owner: "provider", key: `${instance.driverKind}:own` },
        };
        controllers.set(instance, controller);
        return controller;
      }, making.withPermit);
      const personal = Effect.fnUntraced(function* (instance: ProviderInstance) {
        const { auth: environment, ...rest } = instance;
        const auth =
          memberId === OWNER_MEMBER_ID && environment?.credentialBinding?.owner === "t3"
            ? environment
            : yield* controllerFor(instance);
        return {
          ...rest,
          snapshot: snapshotFor(instance),
          ...(auth === undefined ? {} : { auth }),
        };
      });

      return yield* ProviderAuthService.makeWithRelease(sessions.release).pipe(
        Effect.provideService(ProviderInstanceRegistry.ProviderInstanceRegistry, {
          ...instances,
          getInstance: (instanceId: ProviderInstanceId) =>
            instances
              .getInstance(instanceId)
              .pipe(
                Effect.flatMap((instance) =>
                  instance === undefined ? Effect.undefined : personal(instance),
                ),
              ),
          listInstances: instances.listInstances.pipe(
            Effect.flatMap((all) => Effect.forEach(all, personal)),
          ),
        }),
        Effect.provideService(ProjectionStore.ProjectionStoreV2, {
          ...projections,
          getRecoveryThreadIds: (scope) =>
            projections
              .getRecoveryThreadIds(scope)
              .pipe(
                Effect.flatMap(
                  Effect.filter((threadId) =>
                    Effect.map(
                      store.memberThread(threadId),
                      (owned) => owned.memberId === memberId,
                    ),
                  ),
                ),
              ),
        }),
      );
    });

    const service = Effect.flatMap(ExecutionIdentity, (account): Effect.Effect<Service> => {
      if (account === undefined || account.home === undefined) return Effect.succeed(environment);
      const { memberId } = account;
      return Effect.gen(function* () {
        const own = people.get(memberId) ?? (yield* makeFor(memberId));
        people.set(memberId, own);
        return own;
      }).pipe(creating.withPermit);
    });

    const asCaller =
      <Args extends ReadonlyArray<unknown>, A, E>(
        method: (own: Service) => (...args: Args) => Effect.Effect<A, E>,
      ) =>
      (...args: Args) =>
        Effect.flatMap(service, (own) => method(own)(...args));

    return ProviderAuthService.ProviderAuthService.of({
      reconnectProfile: asCaller((own) => own.reconnectProfile),
      importProfile: asCaller((own) => own.importProfile),
      start: asCaller((own) => own.start),
      complete: asCaller((own) => own.complete),
      respond: asCaller((own) => own.respond),
      cancel: asCaller((own) => own.cancel),
      removeMethod: asCaller((own) => own.removeMethod),
      logout: asCaller((own) => own.logout),
      subscribe: (input, client) =>
        Stream.unwrap(Effect.map(service, (own) => own.subscribe(input, client))),
      tryHandlePromptCommand: asCaller((own) => own.tryHandlePromptCommand),
    });
  }),
);
