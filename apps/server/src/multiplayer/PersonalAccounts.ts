import type { MemberId } from "@t3tools/contracts/multiplayer";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "../provider/ProviderInstanceRegistryMutator.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import { rememberAccountFolder } from "./accountFolders.ts";
import * as CommonsSkills from "./CommonsSkills.ts";
import { CurrentPerson, type Person, runAs } from "./CurrentPerson.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";

/**
 * The coding agents whose sign-in T3 Code can keep apart for people who share one computer
 * account, and the options they take over from the environment. Anything that names or holds an
 * account is left out, and so is every driver missing here: `docs/internals/04_environment-auth.md`.
 */
const SEPARATE_ACCOUNTS: ReadonlyMap<
  ProviderDriverKind,
  {
    readonly options: ReadonlyArray<string>;
    /** Its CLI keeps the sign-in in the folder this variable names. */
    readonly folderVariable?: string;
  }
> = new Map([
  [
    ProviderDriverKind.make("claudeAgent"),
    {
      options: [
        "enabled",
        "binaryPath",
        "customModels",
        "launchArgs",
        "autoCompactWindow",
        "idleCompaction",
      ],
      folderVariable: "CLAUDE_CONFIG_DIR",
    },
  ],
  [
    ProviderDriverKind.make("codex"),
    {
      options: ["enabled", "binaryPath", "customModels", "launchArgs"],
      folderVariable: "CODEX_HOME",
    },
  ],
  [ProviderDriverKind.make("antigravity"), { options: ["enabled", "binaryPath", "customModels"] }],
  [ProviderDriverKind.make("cursor"), { options: ["enabled", "customModels"] }],
]);

/** In the server's own environment these would sign everybody in as one person. */
const SIGN_IN_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CONFIG_DIR",
  "CODEX_ACCESS_TOKEN",
  "CODEX_API_KEY",
  "CODEX_HOME",
  "CODEX_SQLITE_HOME",
  "CURSOR_API_KEY",
];

/** Why a coding agent cannot run here, for all but the ones named above in a commons. */
export const unavailableReason = Context.Reference<
  (driver: ProviderDriverKind) => string | undefined
>("t3/multiplayer/PersonalAccounts/unavailableReason", {
  defaultValue: () => () => undefined,
});

const accountsDir = (path: Path.Path, stateDir: string, memberId: string) =>
  path.join(stateDir, "accounts", memberId);

/** Where `claude` and `codex` keep one person's sign-in, by the variable that tells them. */
export const signInFolders = (path: Path.Path, stateDir: string, memberId: MemberId) => {
  const directory = accountsDir(path, stateDir, memberId);
  return {
    directory,
    folders: [...SEPARATE_ACCOUNTS].flatMap(([driver, { folderVariable }]) =>
      folderVariable === undefined
        ? []
        : [
            {
              variable: folderVariable,
              folder: path.join(directory, defaultInstanceIdForDriver(driver)),
            },
          ],
    ),
  };
};

interface InstallationChange {
  readonly seenBy: Account;
  readonly instanceId: ProviderInstanceId;
  readonly installation: string;
}

interface Account {
  /** Undefined for work that is nobody's. */
  readonly person: Person | undefined;
  readonly directory: string;
  readonly scope: Scope.Closeable;
}

export class PersonalAccounts extends Context.Service<
  PersonalAccounts,
  {
    /** Undefined in a personal environment, where everything stays as it is. */
    readonly shared:
      | {
          /** Of the person this work is for. Work for nobody gets one that is never signed in. */
          readonly current: Effect.Effect<Account>;
          readonly nobody: Account;
          readonly installations: PubSub.PubSub<InstallationChange>;
          /** See `CommonsSkills.pluginDirectory`. */
          readonly skills: string | undefined;
        }
      | undefined;
    /** Stops everything a removed person's sign-ins run and deletes them. */
    readonly remove: (memberId: MemberId) => Effect.Effect<void, PlatformError.PlatformError>;
  }
>()("t3/multiplayer/PersonalAccounts") {}

export const layer = Layer.effect(
  PersonalAccounts,
  Effect.gen(function* () {
    const store = yield* MultiplayerStore.MultiplayerStore;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const scope = yield* Effect.scope;
    if (!store.isShared()) {
      const remove = () => Effect.void;
      return PersonalAccounts.of({ shared: undefined, remove });
    }
    // Every process this server starts inherits these.
    // oxlint-disable-next-line effecttsgo/process-env-in-effect -- Config cannot remove one.
    for (const name of SIGN_IN_VARIABLES) delete process.env[name];

    const accounts = new Map<MemberId, Account>();
    const open = (id: MemberId, person: Person | undefined): Account => ({
      person,
      directory: accountsDir(path, stateDir, id),
      scope: Scope.forkUnsafe(scope),
    });
    const nobody = open(MultiplayerStore.NOBODY, undefined);

    return PersonalAccounts.of({
      shared: {
        nobody,
        installations: yield* PubSub.unbounded<InstallationChange>(),
        skills: yield* CommonsSkills.install(stateDir),
        current: Effect.gen(function* () {
          const person = yield* CurrentPerson;
          if (person === undefined) return nobody;
          const opened = accounts.get(person.id);
          if (opened !== undefined) return opened;
          if (!(yield* store.isActive(person.id))) return nobody;
          const account = accounts.get(person.id) ?? open(person.id, person);
          accounts.set(person.id, account);
          return account;
        }),
      },
      remove: Effect.fn("PersonalAccounts.remove")(function* (memberId) {
        const account = accounts.get(memberId);
        accounts.delete(memberId);
        if (account !== undefined) yield* Scope.close(account.scope, Exit.void);
        yield* fs.remove(accountsDir(path, stateDir, memberId), { recursive: true, force: true });
      }),
    });
  }),
);

/** The environment's provider settings as one person's: same providers, their own sign-ins. */
export const personalSettings = (
  settings: ServerSettings,
  folderOf: (instanceId: string) => string,
): ServerSettings => {
  const personal: Record<string, ProviderInstanceConfig> = {};
  const add = (instanceId: string, instance: ProviderInstanceConfig) => {
    const { driver, displayName, accentColor, enabled, usageAccess } = instance;
    const separate = SEPARATE_ACCOUNTS.get(driver);
    const given = (instance.config ?? {}) as Record<string, unknown>;
    personal[instanceId] = {
      driver,
      ...(displayName === undefined ? {} : { displayName }),
      ...(accentColor === undefined ? {} : { accentColor }),
      ...(usageAccess === undefined ? {} : { usageAccess }),
      ...(separate === undefined ? { enabled: false } : enabled === undefined ? {} : { enabled }),
      config: Object.fromEntries([
        ...(separate?.options ?? []).flatMap((name) =>
          name in given ? [[name, given[name]]] : [],
        ),
        ...(separate?.folderVariable === undefined ? [] : [["homePath", folderOf(instanceId)]]),
      ]),
    };
  };
  for (const driver of SEPARATE_ACCOUNTS.keys())
    add(defaultInstanceIdForDriver(driver), { driver });
  for (const [instanceId, instance] of Object.entries(settings.providerInstances)) {
    add(instanceId, instance);
  }
  return {
    ...settings,
    providerInstances: personal as Record<ProviderInstanceId, ProviderInstanceConfig>,
  };
};

const FOLDER_MODE = 0o700;

const makePersonalSettings = Effect.fn("PersonalAccounts.makePersonalSettings")(function* (
  account: Effect.Effect<Account>,
) {
  const base = yield* Settings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const made = new Set<string>();
  const personal = Effect.fnUntraced(function* (settings: ServerSettings) {
    const { directory } = yield* account;
    const folders: Array<string> = [];
    const mapped = personalSettings(settings, (instanceId) => {
      const folder = path.join(directory, instanceId);
      rememberAccountFolder(folder);
      folders.push(folder);
      return folder;
    });
    // Codex refuses a CODEX_HOME that is not there.
    for (const folder of folders) {
      if (made.has(folder)) continue;
      yield* fs
        .makeDirectory(folder, { recursive: true, mode: FOLDER_MODE })
        .pipe(Effect.ignore({ log: true }));
      made.add(folder);
    }
    return mapped;
  });
  const withSettingsSnapshot: typeof base.withSettingsSnapshot = (use) =>
    base.withSettingsSnapshot((settings) => Effect.flatMap(personal(settings), use));
  return Settings.ServerSettingsService.of({
    ...base,
    getSettings: Effect.flatMap(base.getSettings, personal),
    withSettingsSnapshot,
    streamChanges: Stream.mapEffect(base.streamChanges, personal),
    subscribeChanges: Effect.map(base.subscribeChanges, Stream.mapEffect(personal)),
  });
});

/** The settings as the person this work is for has them, for services everybody shares. */
export const layerCurrentSettings = Layer.unwrap(
  Effect.map(PersonalAccounts, ({ shared }) =>
    shared === undefined
      ? Layer.empty
      : Layer.effect(Settings.ServerSettingsService, makePersonalSettings(shared.current)),
  ),
) as Layer.Layer<
  Settings.ServerSettingsService,
  never,
  PersonalAccounts | Settings.ServerSettingsService | FileSystem.FileSystem | Path.Path
>;

/** What one person's copy of the provider services gets in place of the server's own. */
const layerOwn = (account: Account, skills: string | undefined) => {
  const { directory } = account;
  const layerFolders = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // No provider instance can be named this.
      const stateDir = path.join(directory, ".t3");
      yield* fs.makeDirectory(directory, { recursive: true, mode: FOLDER_MODE });
      yield* fs.chmod(directory, FOLDER_MODE);
      yield* fs.makeDirectory(stateDir, { recursive: true });
      return ServerConfig.make({
        ...config,
        stateDir,
        secretsDir: path.join(stateDir, "secrets"),
        providerStatusCacheDir: path.join(stateDir, "caches"),
      });
    }).pipe(Effect.orDie),
  );
  return Layer.mergeAll(
    Layer.succeed(unavailableReason, (driver) =>
      SEPARATE_ACCOUNTS.has(driver)
        ? undefined
        : "Not available in a commons, because it cannot keep people's sign-ins apart.",
    ),
    Layer.succeed(CommonsSkills.pluginDirectory, skills),
    ServerSecretStore.layer.pipe(Layer.orDie),
    Layer.effect(Settings.ServerSettingsService, makePersonalSettings(Effect.succeed(account))),
  ).pipe(Layer.provideMerge(layerFolders));
};

const personal = new WeakMap<ServerProvider, ServerProvider>();
/**
 * Tells clients that whoever they are for may sign in here without managing providers. They say why
 * a coding agent is unavailable only if its program is not what is missing.
 */
const withPersonalSignIn = (answer: ReadonlyArray<ServerProvider>) => {
  return answer.map((provider) => {
    const known = personal.get(provider);
    if (known !== undefined) return known;
    let marked: ServerProvider;
    if (provider.availability === "unavailable") marked = { ...provider, installed: true };
    else if (provider.setup?.canAuthenticate) {
      marked = { ...provider, setup: { ...provider.setup, isPersonal: true } };
    } else return provider;
    personal.set(provider, marked);
    return marked;
  });
};

type Route<Services> = <I extends Services, S>(
  tag: Context.Key<I, S>,
  adapt: (read: {
    readonly effect: <A, E, R>(
      call: (service: S) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly stream: <A, E, R>(
      call: (service: S) => Stream.Stream<A, E, R>,
    ) => Stream.Stream<A, E, R>;
  }) => NoInfer<S>,
) => Context.Context<I>;

export const providerServices = (
  route: Route<
    | ProviderRegistry.ProviderRegistry
    | ProviderInstanceRegistry.ProviderInstanceRegistry
    | ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator
  >,
) =>
  Context.mergeAll(
    route(ProviderRegistry.ProviderRegistry, ({ effect, stream }) => ({
      getProviders: effect((s) => s.getProviders).pipe(Effect.map(withPersonalSignIn)),
      preloadAdapter: (id) => effect((s) => s.preloadAdapter(id)),
      refresh: (driver) => effect((s) => s.refresh(driver)).pipe(Effect.map(withPersonalSignIn)),
      refreshInstance: (id) =>
        effect((s) => s.refreshInstance(id)).pipe(Effect.map(withPersonalSignIn)),
      reloadSecretsAndRefresh: (id) =>
        effect((s) => s.reloadSecretsAndRefresh(id)).pipe(Effect.map(withPersonalSignIn)),
      rebuildMissingAndRefresh: effect((s) => s.rebuildMissingAndRefresh).pipe(
        Effect.map(withPersonalSignIn),
      ),
      applySecretAndRefresh: (ref, value) =>
        effect((s) => s.applySecretAndRefresh(ref, value)).pipe(Effect.map(withPersonalSignIn)),
      prepareUpdate: (ids) => effect((s) => s.prepareUpdate(ids)),
      refreshAfterUpdate: (driver, id) =>
        effect((s) => s.refreshAfterUpdate(driver, id)).pipe(Effect.map(withPersonalSignIn)),
      refreshWorkspaceSnapshot: (input) =>
        effect((s) => s.refreshWorkspaceSnapshot(input)).pipe(Effect.map(withPersonalSignIn)),
      rescanWorkspace: (cwd) => effect((s) => s.rescanWorkspace(cwd)),
      runtimeModeLimits: (input) => effect((s) => s.runtimeModeLimits(input)),
      invalidateModelCaches: (input) => effect((s) => s.invalidateModelCaches(input)),
      refreshModelCatalog: effect((s) => s.refreshModelCatalog),
      refreshUsageLimits: (id, options) => effect((s) => s.refreshUsageLimits(id, options)),
      getProviderMaintenanceCapabilitiesForInstance: (...args) =>
        effect((s) => s.getProviderMaintenanceCapabilitiesForInstance(...args)),
      setProviderMaintenanceActionState: (input) =>
        effect((s) => s.setProviderMaintenanceActionState(input)).pipe(
          Effect.map(withPersonalSignIn),
        ),
      streamChanges: stream((s) => s.streamChanges).pipe(Stream.map(withPersonalSignIn)),
    })),
    route(ProviderInstanceRegistry.ProviderInstanceRegistry, ({ effect, stream }) => ({
      getInstance: (id) => effect((s) => s.getInstance(id)),
      listInstances: effect((s) => s.listInstances),
      listUnavailable: effect((s) => s.listUnavailable).pipe(Effect.map(withPersonalSignIn)),
      streamChanges: stream((s) => s.streamChanges),
      subscribeChanges: effect((s) => s.subscribeChanges),
    })),
    route(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator, ({ effect }) => ({
      reconcile: (config) => effect((s) => s.reconcile(config)),
      reloadSecrets: (id) => effect((s) => s.reloadSecrets(id)),
      rebuild: (ids) => effect((s) => s.rebuild(ids)),
      applySecret: (ref, value) => effect((s) => s.applySecret(ref, value)),
    })),
  );

type PerPerson<Services, E, R> = Layer.Layer<
  Services,
  E,
  R | PersonalAccounts | Layer.Services<ReturnType<typeof layerOwn>>
>;

/**
 * Builds a layer once for each person in a commons, over that person's own sign-ins,
 * and lets every call reach the copy of whoever the calling fiber works for. Its ids and wire
 * format stay the ones of a personal environment, so no client, thread or setting has to know.
 * In a personal environment it is the layer itself.
 */
export const perPerson = <Services, E, R, Over = never, Beside = never>(
  base: Layer.Layer<Services, E, R>,
  adapt: (route: Route<NoInfer<Services>>) => Context.Context<NoInfer<Services>>,
  options: {
    /** Only in a commons: runs beside each copy. */
    readonly beside?: Layer.Layer<never, never, Beside>;
    /** Only in a commons: what each copy gets in place of the server's own. */
    readonly over?: (account: Account) => Layer.Layer<never, never, Over>;
  } = {},
): PerPerson<Services, E, R | Over | Exclude<Beside, Services>> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { shared } = yield* PersonalAccounts;
      if (shared === undefined) return base;
      return Layer.effectContext(
        Effect.gen(function* () {
          const context = yield* Effect.context<R | Scope.Scope>();
          // The one queue its worker reads. Every other layer is a person's own.
          const continuations = yield* Layer.build(ProviderContinuationRequests.layer);
          const build = Effect.fn("PersonalAccounts.build")(function* (account: Account) {
            const memo = yield* Layer.makeMemoMap;
            yield* memo.getOrElseMemoize(ProviderContinuationRequests.layer, account.scope, () =>
              Effect.succeed(continuations),
            );
            // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- `PerPerson` lists the rest.
            const layer = (options.beside ?? Layer.empty).pipe(
              Layer.provideMerge(base),
              Layer.provide(options.over?.(account) ?? Layer.empty),
              Layer.provide(layerOwn(account, shared.skills)),
            ) as Layer.Layer<Services, E, R>;
            return yield* Layer.buildWithMemoMap(layer, memo, account.scope).pipe(
              Effect.provideContext(context),
              runAs(account.person),
            );
          });
          const nobody = yield* build(shared.nobody);
          const copies = new WeakMap<Account, Deferred.Deferred<Context.Context<Services>>>();
          const own = Effect.flatMap(shared.current, (account) => {
            if (account === shared.nobody) return Effect.succeed(nobody);
            const known = copies.get(account);
            if (known !== undefined) return Deferred.await(known);
            const copy = Deferred.makeUnsafe<Context.Context<Services>>();
            copies.set(account, copy);
            // In the account's scope: the first caller may be gone before this is done.
            return build(account).pipe(
              Effect.orDie,
              Effect.onExit((exit) =>
                Effect.suspend(() => {
                  if (Exit.isFailure(exit)) copies.delete(account);
                  return Deferred.done(copy, exit);
                }),
              ),
              Effect.forkIn(account.scope),
              Effect.andThen(Deferred.await(copy)),
            );
          });
          return adapt((tag, make) => {
            const service = Effect.map(own, (copy) => Context.get(copy, tag));
            return Context.make(
              tag,
              make({
                effect: (call) => Effect.flatMap(service, call),
                stream: (call) => Stream.unwrap(Effect.map(service, call)),
              }),
            );
          });
        }),
      );
    }),
  ) as PerPerson<Services, E, R | Over | Exclude<Beside, Services>>;

const installationOf = ({ installed, version }: ServerProvider) => `${installed} ${version}`;

/** The programs are everyone's, so what one person installs or updates the others see too. */
export const layerInstallations = Layer.effectDiscard(
  Effect.gen(function* () {
    const { shared } = yield* PersonalAccounts;
    if (shared === undefined) return;
    const account = yield* shared.current;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    const seen = new Map<ProviderInstanceId, string>();
    for (const provider of yield* providers.getProviders) {
      seen.set(provider.instanceId, installationOf(provider));
    }
    yield* providers.streamChanges.pipe(
      Stream.runForEach((changed) =>
        Effect.forEach(
          changed,
          (provider) => {
            const { instanceId } = provider;
            const installation = installationOf(provider);
            const before = seen.get(instanceId);
            seen.set(instanceId, installation);
            return before === undefined || before === installation
              ? Effect.void
              : PubSub.publish(shared.installations, { seenBy: account, instanceId, installation });
          },
          { discard: true },
        ),
      ),
      Effect.forkScoped,
    );
    yield* Stream.fromPubSub(shared.installations).pipe(
      Stream.filter(
        (change) =>
          change.seenBy !== account && seen.get(change.instanceId) !== change.installation,
      ),
      Stream.runForEach(({ instanceId }) => providers.refreshInstance(instanceId)),
      Effect.forkScoped,
    );
  }),
);

/** Everyone's copies name the same programs, so the gate that all of them wait at hears it once. */
export const overOneGate = ({ person }: Account) =>
  Layer.effect(
    ProviderInstallationGate.ProviderInstallationGate,
    Effect.map(ProviderInstallationGate.ProviderInstallationGate, (gate) =>
      person === undefined ? gate : { ...gate, setInstallationResolver: () => Effect.void },
    ),
  );

/** Usage and history of a coding agent that was used outside T3 Code belong to nobody here. */
export const overOwnHome = ({ directory }: Account) =>
  Layer.succeed(HostProcess.HomeDirectory, directory);

/** Signing in or out stops the person's own sessions, and work for nobody signs in nowhere. */
export const overOwnSignIns = ({ person }: Account) =>
  Layer.mergeAll(
    Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const base = yield* ProjectionStore.ProjectionStoreV2;
        const store = yield* MultiplayerStore.MultiplayerStore;
        return ProjectionStore.ProjectionStoreV2.of({
          ...base,
          getRecoveryThreadIds: Effect.fn("PersonalAccounts.getRecoveryThreadIds")(
            function* (kind) {
              return yield* Effect.filter(yield* base.getRecoveryThreadIds(kind), (threadId) =>
                Effect.map(store.memberThread(threadId), ({ memberId }) => memberId === person?.id),
              );
            },
          ),
        });
      }),
    ),
    person === undefined
      ? Layer.effect(
          ProviderInstanceRegistry.ProviderInstanceRegistry,
          Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (registry) => ({
            ...registry,
            getInstance: () => Effect.undefined,
            listInstances: Effect.succeed([]),
          })),
        )
      : Layer.empty,
  );
