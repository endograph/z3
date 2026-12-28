import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type ExecutionAccount,
  ExecutionIdentity,
  ownerLoginDetail,
  runAs,
} from "@t3tools/shared/executionIdentity";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

const CHECK_TIMEOUT = Duration.seconds(60);
const RECHECK_AFTER_MS = 5 * 60_000;
/** Nothing says when someone signs in with a provider's own CLI. */
const SIGNED_OUT_RECHECK = Duration.minutes(1);
const SIGNED_OUT_RECHECK_AFTER_MS = 20_000;

interface Checked {
  readonly provider: ServerProvider | undefined;
  readonly at: number;
}

const asServer = runAs(undefined);

/** A provider without what the server itself says about its login and usage. */
const withoutLogin = (
  {
    auth: _auth,
    usageLimits: _usageLimits,
    message: _message,
    runtimePaths: _runtimePaths,
    ...provider
  }: ServerProvider,
  signsInHere: boolean,
): ServerProvider => ({
  ...provider,
  ...(provider.setup === undefined
    ? {}
    : { setup: { ...provider.setup, canAuthenticate: signsInHere, isPersonal: signsInHere } }),
  auth: { status: "unknown" },
});

function providerFor(
  account: ExecutionAccount,
  provider: ServerProvider,
  checked: ServerProvider | undefined,
  /** Its own CLI keeps the login. Signing in to any other would sign in the server. */
  keepsLogin: boolean,
  /** T3 Code keeps its login, which is the owner's. */
  isOwnersLogin: boolean,
): ServerProvider {
  if (!provider.enabled || (isOwnersLogin && account.isOwner)) return provider;
  const known = withoutLogin(provider, keepsLogin && account.home !== null);
  if (account.home === null || isOwnersLogin) {
    return {
      ...known,
      status: "error",
      message: account.problem ?? ownerLoginDetail(provider.displayName ?? provider.instanceId),
    };
  }
  if (checked === undefined) {
    return provider.auth.status === "unauthenticated" ? { ...known, status: "ready" } : known;
  }
  return {
    ...known,
    status: checked.status,
    auth: checked.auth,
    installed: checked.installed,
    version: checked.version,
    checkedAt: checked.checkedAt,
    models: checked.models.length > 0 ? checked.models : provider.models,
    ...(checked.message === undefined ? {} : { message: checked.message }),
    ...(checked.subProviders === undefined ? {} : { subProviders: checked.subProviders }),
    ...(checked.usageLimits === undefined ? {} : { usageLimits: checked.usageLimits }),
  };
}

/** Whether a provider is ready depends on whose login it uses, so each person has their own answer. */
export const layer = Layer.effect(
  ProviderRegistry.ProviderRegistry,
  Effect.gen(function* () {
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const scope = yield* Effect.scope;
    const changed = yield* PubSub.unbounded<string>();
    const people = new Map<string, Map<ProviderInstanceId, Checked>>();
    // Each check starts a CLI.
    const checks = yield* Semaphore.make(2);

    /** The server's own list, whoever asks: it goes to everyone, so it never checks a person's login. */
    const base = {
      getProviders: registry.getProviders,
      refresh: (...args: Parameters<typeof registry.refresh>) =>
        registry.refresh(...args).pipe(asServer),
      refreshInstance: (...args: Parameters<typeof registry.refreshInstance>) =>
        registry.refreshInstance(...args).pipe(asServer),
    };

    /** Undefined where everything runs as the server: a personal environment. */
    const person = Effect.map(ExecutionIdentity, (account) =>
      account?.home === undefined ? undefined : account,
    );
    const checkedFor = (memberId: string) => {
      const known = people.get(memberId) ?? new Map<ProviderInstanceId, Checked>();
      people.set(memberId, known);
      return known;
    };

    const check = Effect.fn("MemberProviders.check")(function* (
      account: ExecutionAccount,
      instanceId: ProviderInstanceId,
    ) {
      const instance = yield* instances.getInstance(instanceId);
      if (instance?.enabled !== true || instance.snapshot.check === undefined) return;
      const provider = yield* instance.snapshot.check.pipe(
        runAs(account),
        Effect.timeout(CHECK_TIMEOUT),
        checks.withPermit,
        Effect.tapCause((cause) =>
          Effect.logWarning("Could not check a provider for a person here.", { instanceId, cause }),
        ),
        Effect.orElseSucceed(() => undefined),
      );
      checkedFor(account.memberId).set(instanceId, {
        provider,
        at: yield* Clock.currentTimeMillis,
      });
      yield* PubSub.publish(changed, account.memberId);
    });

    const checkStale = Effect.fnUntraced(function* (
      account: ExecutionAccount,
      providers: ReadonlyArray<ServerProvider>,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const known = checkedFor(account.memberId);
      for (const { instanceId, enabled } of providers) {
        const last = known.get(instanceId);
        const signedOut = last?.provider?.auth.status === "unauthenticated";
        const goodFor = signedOut ? SIGNED_OUT_RECHECK_AFTER_MS : RECHECK_AFTER_MS;
        if (!enabled || (last !== undefined && now - last.at < goodFor)) continue;
        // Taken first, so readers that arrive meanwhile do not start another.
        known.set(instanceId, { provider: last?.provider, at: now });
        yield* Effect.forkIn(check(account, instanceId), scope);
      }
    });

    const view = Effect.fnUntraced(function* (providers: ReadonlyArray<ServerProvider>) {
      const account = yield* person;
      if (account === undefined) return providers;
      const known = account.home ? checkedFor(account.memberId) : undefined;
      const all = new Map(
        (yield* instances.listInstances).map((instance) => [instance.instanceId, instance]),
      );
      return providers.map((provider) =>
        providerFor(
          account,
          provider,
          known?.get(provider.instanceId)?.provider,
          all.get(provider.instanceId)?.makePersonalAuth !== undefined,
          all.get(provider.instanceId)?.auth?.credentialBinding?.owner === "t3",
        ),
      );
    });

    const getProviders = Effect.gen(function* () {
      const providers = yield* base.getProviders;
      const account = yield* person;
      if (account?.home) yield* checkStale(account, providers);
      return yield* view(providers);
    });

    /** What a refresh of the server's own list leaves out. */
    const recheck = Effect.fnUntraced(function* (
      wanted: (provider: ServerProvider) => boolean,
      providers: ReadonlyArray<ServerProvider>,
    ) {
      const account = yield* person;
      if (!account?.home) return yield* view(providers);
      yield* Effect.forEach(
        providers.filter((provider) => provider.enabled && wanted(provider)),
        (provider) => check(account, provider.instanceId),
        { concurrency: "unbounded", discard: true },
      );
      return yield* view(providers);
    });

    const personalChanges = Effect.fnUntraced(function* (account: ExecutionAccount) {
      const own = yield* PubSub.subscribe(changed);
      const recheckSignedOut = base.getProviders.pipe(
        Effect.map((providers) =>
          providers.filter(
            ({ instanceId }) =>
              checkedFor(account.memberId).get(instanceId)?.provider?.auth.status ===
              "unauthenticated",
          ),
        ),
        Effect.flatMap((signedOut) => checkStale(account, signedOut)),
      );
      return Stream.mergeAll(
        [
          registry.streamChanges,
          Stream.fromSubscription(own).pipe(
            Stream.filter((who) => who === account.memberId),
            Stream.mapEffect(() => base.getProviders),
          ),
          Stream.fromSchedule(Schedule.spaced(SIGNED_OUT_RECHECK)).pipe(
            Stream.mapEffect(() => recheckSignedOut),
            Stream.drain,
          ),
        ],
        { concurrency: "unbounded" },
      ).pipe(Stream.mapEffect(view));
    });

    return ProviderRegistry.ProviderRegistry.of({
      ...registry,
      getProviders,
      refresh: Effect.fn("MemberProviders.refresh")(function* (driver) {
        return yield* recheck(
          (provider) => driver === undefined || provider.driver === driver,
          yield* base.refresh(driver),
        );
      }),
      refreshInstance: Effect.fn("MemberProviders.refreshInstance")(function* (instanceId) {
        return yield* recheck(
          (provider) => provider.instanceId === instanceId,
          yield* base.refreshInstance(instanceId),
        );
      }),
      refreshUsageLimits: Effect.fn("MemberProviders.refreshUsageLimits")(
        function* (instanceId, options) {
          if ((yield* person) === undefined) {
            return yield* registry.refreshUsageLimits(instanceId, options);
          }
          yield* recheck(
            (provider) => instanceId === undefined || provider.instanceId === instanceId,
            yield* base.getProviders,
          );
        },
      ),
      reloadSecretsAndRefresh: Effect.fn("MemberProviders.reloadSecretsAndRefresh")(
        function* (instanceId) {
          return yield* view(yield* registry.reloadSecretsAndRefresh(instanceId).pipe(asServer));
        },
      ),
      rebuildMissingAndRefresh: registry.rebuildMissingAndRefresh.pipe(
        asServer,
        Effect.flatMap(view),
      ),
      applySecretAndRefresh: Effect.fn("MemberProviders.applySecretAndRefresh")(
        function* (reference, value) {
          return yield* view(
            yield* registry.applySecretAndRefresh(reference, value).pipe(asServer),
          );
        },
      ),
      refreshAfterUpdate: Effect.fn("MemberProviders.refreshAfterUpdate")(
        function* (driver, instanceId) {
          return yield* view(yield* registry.refreshAfterUpdate(driver, instanceId).pipe(asServer));
        },
      ),
      refreshWorkspaceSnapshot: Effect.fn("MemberProviders.refreshWorkspaceSnapshot")(
        function* (input) {
          return yield* view(yield* registry.refreshWorkspaceSnapshot(input).pipe(asServer));
        },
      ),
      setProviderMaintenanceActionState: Effect.fn(
        "MemberProviders.setProviderMaintenanceActionState",
      )(function* (input) {
        return yield* view(yield* registry.setProviderMaintenanceActionState(input));
      }),
      get streamChanges() {
        return Stream.unwrap(
          Effect.flatMap(person, (account) =>
            account?.home
              ? personalChanges(account)
              : Effect.succeed(
                  account === undefined
                    ? registry.streamChanges
                    : Stream.mapEffect(registry.streamChanges, view),
                ),
          ),
        );
      },
    });
  }),
);
