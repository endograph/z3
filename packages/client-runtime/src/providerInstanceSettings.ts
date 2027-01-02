import {
  AuthProvidersManageScope,
  sessionGrantsScope,
  type SessionGrantInput,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isManagedDriverAllowed,
  isManagedSettingPath,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_SERVER_SETTINGS,
  disallowedProviderMessage,
  requiredScopesForServerSettingsPatch,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  textGeneratorForSelection,
  type ProjectSettingsOverrides,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import type { ProviderSignInKey } from "@t3tools/provider-core/client";
import { mSource, msg, type M, type Msg } from "gt-i18n";

import {
  connectionErrorText,
  connectionStatusTitle,
  type EnvironmentConnectionPhase,
  type EnvironmentConnectionPresentation,
} from "./connection/index.ts";
import { thrownErrorMessage } from "./errors/index.ts";
import { providerClients } from "./providerClients.ts";
import { providerEnvironmentWithoutNames } from "./providerEnvironmentVariables.ts";
import { deriveProviderSettingsFields, packageFieldText } from "./providerSettingsForm.ts";
import { getProviderInstanceSummary, installedProviderVersion } from "./providerStatus.ts";
import { isProviderCheckPending } from "./state/providerInstanceDisplay.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "./state/runtime.ts";
import { normalizeProviderAccentColor } from "./state/providerInstanceDisplay.ts";

export function isProviderSettingsEnvironmentAvailable(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
}): boolean {
  return input.connectionPhase === "connected" && input.hasServerConfig;
}

export type ProviderEnvironmentAccess =
  | { readonly kind: "editable" }
  | { readonly kind: "loading"; readonly reason: "config" | "permissions" }
  | { readonly kind: "read-only" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error" };

export type ProviderOperateAccess = "granted" | "denied" | "pending";

export function resolveRemoteOperateAccess(input: {
  readonly session: SessionGrantInput | null;
  readonly isPending: boolean;
  readonly hasError: boolean;
}): ProviderOperateAccess {
  if (input.hasError) return "denied";
  if (input.session === null) return input.isPending ? "pending" : "denied";
  return sessionGrantsScope(input.session, AuthProvidersManageScope) ? "granted" : "denied";
}

/** Older servers save an instance without the fields their schema lacks (e.g. `usageAccess`). */
function providerInstanceFieldsDropped(
  sent: ProviderInstanceConfig,
  saved: ProviderInstanceConfig | undefined,
): boolean {
  if (saved === undefined) return false;
  return Object.entries(sent).some(
    ([key, value]) =>
      key !== "config" &&
      value !== undefined &&
      saved[key as keyof ProviderInstanceConfig] === undefined,
  );
}

/** Sends providerInstances even when empty; omission preserves the stored map for older clients. */
export function buildProviderInstanceOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  instanceId: ProviderInstanceId,
  value: boolean | undefined,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const patch: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const instances = { ...current?.providerInstances };
    const instance = { ...instances[instanceId] };
    if (value === undefined) delete instance.enabled;
    else instance.enabled = value;
    if (Object.keys(instance).length > 0) instances[instanceId] = instance;
    else delete instances[instanceId];

    const { providerInstances: _omit, ...rest } = current ?? {};
    const nextEntry: ProjectSettingsOverrides = { ...rest, providerInstances: instances };
    patch[projectId] =
      Object.keys(rest).length === 0 && Object.keys(instances).length === 0 ? null : nextEntry;
  }
  return patch;
}

export function classifyProviderEnvironmentAccess(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
  readonly operateAccess: ProviderOperateAccess;
}): ProviderEnvironmentAccess {
  if (input.connectionPhase === "error") {
    return { kind: "error" };
  }
  if (input.connectionPhase !== "connected") {
    return { kind: "unavailable" };
  }
  if (!input.hasServerConfig) {
    return { kind: "loading", reason: "config" };
  }
  if (input.operateAccess === "pending") {
    return { kind: "loading", reason: "permissions" };
  }
  if (input.operateAccess === "denied") {
    return { kind: "read-only" };
  }
  return { kind: "editable" };
}

export function providerEnvironmentUnavailableText(
  access: Exclude<ProviderEnvironmentAccess, { kind: "editable" | "read-only" }>,
  environment: { readonly label: string; readonly connection: EnvironmentConnectionPresentation },
  resolve: M = mSource,
): { readonly title: string; readonly description: string; readonly error: string | null } {
  if (access.kind === "loading") {
    return {
      title: resolve(msg("Loading provider settings")),
      description:
        access.reason === "permissions"
          ? resolve(msg("Checking what this session is allowed to change."))
          : resolve(msg`Waiting for ${{ environment: environment.label }}'s configuration.`),
      error: null,
    };
  }
  return {
    title:
      access.kind === "error"
        ? resolve(msg("Could not connect to this device"))
        : resolve(msg("Provider settings are unavailable")),
    description: connectionStatusTitle(environment.connection, resolve),
    error: connectionErrorText(environment.connection, resolve),
  };
}

export interface ManagedInstanceLocks {
  /** Keys inside the instance's `config` users cannot change. */
  readonly configKeys: ReadonlySet<string>;
  /** Environment variables users cannot edit, rename, or remove. */
  readonly environmentNames: ReadonlySet<string>;
  /** Under a runtime-mode ceiling every variable is the administrator's, not only named ones. */
  readonly wholeEnvironment: boolean;
  readonly reason: string;
}

/** What the policy pins on instances of `driver`, or undefined when nothing is. */
export function managedInstanceLocks(
  policy: ManagedPolicySummary | undefined,
  driver: ProviderDriverKind,
  resolve: M = mSource,
): ManagedInstanceLocks | undefined {
  const paths = policy?.limits?.providers?.lockedInstanceFields?.[driver];
  if (policy === undefined || paths === undefined || paths.length === 0) return undefined;
  const fieldsUnder = (prefix: string) =>
    new Set(paths.flatMap((path) => (path.startsWith(prefix) ? [path.slice(prefix.length)] : [])));
  return {
    configKeys: fieldsUnder("config."),
    environmentNames: fieldsUnder("environment."),
    wholeEnvironment: paths.includes("environment"),
    reason: resolve(msg`Managed by ${{ organization: policy.organization }}.`),
  };
}

/** Why the policy refuses turning `driver` on; turning it off stays the user's call. */
export function managedProviderEnableDenial(
  policy: ManagedPolicySummary | undefined,
  driver: ProviderDriverKind,
): string | undefined {
  return isManagedDriverAllowed(policy, driver)
    ? undefined
    : disallowedProviderMessage(
        policy?.organization,
        providerClients.get(driver)?.label ?? String(driver),
      );
}

export interface ProviderInstanceEnablement {
  /** What the switch shows: whether every checkout has it on, or the device's value. */
  readonly enabled: boolean;
  /** The project's checkouts disagree. */
  readonly mixed: boolean;
  readonly deviceEnabled: boolean;
  readonly projectScoped: boolean;
  /** At least one checkout has its own choice, so there is one to reset. */
  readonly overridden: boolean;
  /** Why the selected project cannot have its own choice here. Never fall back to the device's. */
  readonly projectDenial: "no-checkout" | "unsupported" | undefined;
}

/**
 * The selected project's checkouts on an environment, or null without a selected project. A
 * selected project with none here, or no longer known, gives an empty list.
 */
export function selectedProjectIds(
  groups: ReadonlyArray<{
    readonly key: string;
    readonly members: ReadonlyArray<{
      readonly project: { readonly id: ProjectId; readonly environmentId: EnvironmentId };
    }>;
  }>,
  selectedProjectKey: string | null,
  environmentId: EnvironmentId,
): ReadonlyArray<ProjectId> | null {
  if (selectedProjectKey === null) return null;
  return (groups.find((group) => group.key === selectedProjectKey)?.members ?? [])
    .filter(({ project }) => project.environmentId === environmentId)
    .map(({ project }) => project.id);
}

/** Null `projectIds` is the device scope. */
export function resolveProviderInstanceEnablement(
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  row: ProviderInstanceRow,
  projectIds: ReadonlyArray<ProjectId> | null,
  supportsProjectOverrides: boolean,
): ProviderInstanceEnablement {
  const deviceEnabled = resolveProviderInstanceEnabled(
    row.explicitInstance ?? { driver: row.driver },
  );
  const device = { enabled: deviceEnabled, mixed: false, deviceEnabled, overridden: false };
  if (projectIds === null) return { ...device, projectScoped: false, projectDenial: undefined };
  if (projectIds.length === 0 || !supportsProjectOverrides) {
    return {
      ...device,
      projectScoped: true,
      projectDenial: projectIds.length === 0 ? "no-checkout" : "unsupported",
    };
  }
  const values = projectIds.map((id) =>
    resolveProjectProviderInstanceEnabled(settings, id, row.instanceId),
  );
  const enabled = values.every(Boolean);
  return {
    enabled,
    mixed: !enabled && values.some(Boolean),
    deviceEnabled,
    projectScoped: true,
    overridden: projectIds.some(
      (id) =>
        settings.projectSettingsOverrides[id]?.providerInstances?.[row.instanceId]?.enabled !==
        undefined,
    ),
    projectDenial: undefined,
  };
}

/**
 * Whether the session may write this override. It is a plain setting, but the write resends each
 * project's whole entry, which takes more when that holds scripts or the project's own MCP servers.
 */
export function canWriteProviderOverride(
  session: SessionGrantInput | null,
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: ReadonlyArray<ProjectId>,
  instanceId: ProviderInstanceId,
): boolean {
  return (
    session !== null &&
    requiredScopesForServerSettingsPatch({
      projectSettingsOverrides: buildProviderInstanceOverridePatch(
        settings,
        projectIds,
        instanceId,
        undefined,
      ),
    }).every((scope) => sessionGrantsScope(session, scope))
  );
}

/** Whether the app can sign this provider in or out. */
export const canManageProviderAccount = (
  provider: Pick<ServerProvider, "driver" | "installed" | "setup">,
): boolean =>
  provider.setup?.canAuthenticate === true ||
  (provider.driver === ACP_REGISTRY_DRIVER && provider.installed);

/**
 * Whether this person may sign in to a provider here, and out of it. In a commons each of them has
 * an account of their own, so that takes no permission to manage providers.
 */
export const maySignInToProvider = (
  provider: Pick<ServerProvider, "driver" | "installed" | "setup">,
  canManage: boolean,
): boolean =>
  canManage
    ? canManageProviderAccount(provider)
    : provider.setup?.isPersonal === true && provider.setup.canAuthenticate;

/** Whether a provider only waits for this person to sign in to their own account in a commons. */
export const needsPersonalSignIn = (
  provider: Pick<ServerProvider, "driver" | "installed" | "setup" | "enabled" | "auth">,
): boolean =>
  provider.enabled &&
  provider.installed &&
  provider.auth.status === "unauthenticated" &&
  maySignInToProvider(provider, false);

type OwnAgent = Parameters<typeof needsPersonalSignIn>[0] & Pick<ServerProvider, "status">;

const isMissing = (provider: OwnAgent): boolean =>
  !provider.installed &&
  provider.setup?.isPersonal === true &&
  !(provider.enabled && isProviderCheckPending(provider));

/**
 * Whether whoever manages a commons's providers can add this agent to it from the app. Some start
 * turned off: their page turns them on, and then offers to install what is missing.
 */
export const canAddToCommons = (provider: OwnAgent): boolean =>
  isMissing(provider) && (!provider.enabled || provider.setup?.canInstall === true);

/** Nobody has looked yet whether an agent that is turned off is installed. */
export const addToCommonsLabel = (provider: OwnAgent, name: string): Msg | string =>
  provider.enabled ? msg`Install ${{ provider: name }}` : msg`Set up ${{ provider: name }}`;

/**
 * What someone new to a commons does first: signs in to an agent of their own, or starts. Whoever
 * manages its providers can also add the agents that are missing.
 */
export function ownAgents<Provider extends OwnAgent>(
  providers: ReadonlyArray<Provider>,
  canManageProviders: boolean,
): {
  readonly isReady: boolean;
  readonly signIns: ReadonlyArray<Provider>;
  readonly additions: ReadonlyArray<Provider>;
  readonly note: Msg | string;
} {
  const isReady = providers.some(
    (provider) =>
      provider.enabled && provider.installed && provider.auth.status === "authenticated",
  );
  const signIns = isReady ? [] : providers.filter(needsPersonalSignIn);
  const additions = isReady || !canManageProviders ? [] : providers.filter(canAddToCommons);
  const possible = providers.filter(({ enabled, setup }) => enabled && setup?.isPersonal);
  const note =
    signIns.length > 0
      ? msg("To start working, sign in to your own coding agent.")
      : additions.length > 0
        ? msg("To start working, install a coding agent here and sign in to it.")
        : possible.length > 0 && possible.every(isMissing)
          ? msg("No coding agent is installed here yet. Ask the owner to install one.")
          : msg("Your own threads will be listed here.");
  return { isReady, signIns, additions, note };
}

/** Says what a session that can't manage an environment's providers may do with them. */
export const providerReadOnlyNote = (environment: string, maySignIn: boolean): Msg | string =>
  maySignIn
    ? msg`Only the owner can change provider settings on ${{ environment }}. You can sign in to your own accounts.`
    : msg`This session can view ${{ environment }}'s providers but can't change their settings.`;

const CURSOR_DRIVER = ProviderDriverKind.make("cursor");
const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");
const ALWAYS_LISTED_DRIVERS: ReadonlySet<string> = new Set(["codex", "claudeAgent"]);

export interface ProviderInstanceRow {
  readonly instanceId: ProviderInstanceId;
  /** Undefined for a default slot the user never configured. */
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly driver: ProviderDriverKind;
  /** A default slot resets instead of being deleted. */
  readonly isDefault: boolean;
}

/** Every instance Settings → Providers lists for an environment; `targetInstanceId` always shows. */
export function deriveProviderInstanceRows(
  settings: Pick<ServerSettings, "providerInstances">,
  serverProviders: ReadonlyArray<Pick<ServerProvider, "instanceId">>,
  targetInstanceId?: ProviderInstanceId,
): ReadonlyArray<ProviderInstanceRow> {
  const byDriver = new Map<ProviderDriverKind, ProviderInstanceRow[]>();
  for (const [id, instance] of Object.entries(settings.providerInstances ?? {})) {
    const list = byDriver.get(instance.driver) ?? [];
    list.push({
      instanceId: id as ProviderInstanceId,
      explicitInstance: instance,
      driver: instance.driver,
      isDefault: false,
    });
    byDriver.set(instance.driver, list);
  }

  const rows: ProviderInstanceRow[] = [];
  for (const definition of providerClients.definitions) {
    const driver = definition.driverKind;
    const defaultInstanceId = defaultInstanceIdForDriver(driver);
    if (
      driver === CURSOR_DRIVER &&
      !serverProviders.some((provider) => provider.instanceId === defaultInstanceId)
    ) {
      continue;
    }
    const explicitInstance = settings.providerInstances?.[defaultInstanceId];
    // An instance of another driver can own this id; it is listed under its own driver.
    const slotTakenByOtherDriver =
      explicitInstance !== undefined && explicitInstance.driver !== driver;
    const hasDefaultSlot =
      definition.hasDefaultInstance !== false || explicitInstance !== undefined;
    if (
      hasDefaultSlot &&
      !slotTakenByOtherDriver &&
      (ALWAYS_LISTED_DRIVERS.has(driver) ||
        explicitInstance !== undefined ||
        resolveProviderInstanceEnabled({ driver }) ||
        defaultInstanceId === targetInstanceId)
    ) {
      rows.push({ instanceId: defaultInstanceId, explicitInstance, driver, isDefault: true });
    }
    rows.push(
      ...(byDriver.get(driver) ?? []).filter((row) => row.instanceId !== defaultInstanceId),
    );
    byDriver.delete(driver);
  }
  // Drivers this build does not know keep their rows, so a fork's instances stay reachable.
  return [...rows, ...[...byDriver.values()].flat()];
}

export function providerInstanceName(instance: ProviderInstanceConfig): string {
  return (
    instance.displayName?.trim() ||
    providerClients.get(instance.driver)?.label ||
    String(instance.driver)
  );
}

export function readProviderConfigText(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function readCodexSetupMode(config: unknown): "managed" | "existing" {
  return readProviderConfigText(config, "setupMode") === "managed" ? "managed" : "existing";
}

export const withCodexSetupMode = (
  instance: ProviderInstanceConfig,
  setupMode: "managed" | "existing",
): ProviderInstanceConfig => ({
  ...instance,
  enabled: true,
  config: {
    ...(instance.config !== null && typeof instance.config === "object" ? instance.config : {}),
    enabled: true,
    setupMode,
  },
});

/** Older settings can also keep `enabled: false` inside `config`, which would still turn it off. */
export function withProviderEnabled(
  instance: ProviderInstanceConfig,
  enabled: boolean,
): ProviderInstanceConfig {
  const { config } = instance;
  const configOff =
    typeof config === "object" &&
    config !== null &&
    "enabled" in config &&
    config.enabled === false;
  return {
    ...instance,
    enabled,
    ...(enabled && configOff ? { config: { ...config, enabled: true } } : {}),
  };
}

/** A leftover `grok` instance always resolves as off, so its switch cannot turn it on. */
export const isProviderSwitchFixed = (driver: string): boolean => driver === "grok";

export function withProviderDisplayName(
  instance: ProviderInstanceConfig,
  value: string,
): ProviderInstanceConfig {
  const { displayName: _omit, ...rest } = instance;
  const displayName = value.trim();
  return displayName.length > 0 ? { ...rest, displayName } : rest;
}

export function withProviderAccentColor(
  instance: ProviderInstanceConfig,
  value: string,
): ProviderInstanceConfig {
  const { accentColor: _omit, ...rest } = instance;
  const accentColor = normalizeProviderAccentColor(value);
  return accentColor ? { ...rest, accentColor } : rest;
}

export function withProviderConfig(
  instance: ProviderInstanceConfig,
  config: Record<string, unknown> | undefined,
): ProviderInstanceConfig {
  const { config: _omit, ...rest } = instance;
  return config !== undefined ? { ...rest, config } : rest;
}

export function withProviderEnvironment(
  instance: ProviderInstanceConfig,
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
): ProviderInstanceConfig {
  const { environment: _omit, ...rest } = instance;
  const named = environment.filter((variable) => variable.name.trim().length > 0);
  return named.length > 0 ? { ...rest, environment: named } : rest;
}

/**
 * Replaces the variables that have no field of their own. One named like a field takes its place,
 * so a name is never saved twice: the last would win while the field shows the first.
 */
export function withGenericProviderEnvironment(
  instance: ProviderInstanceConfig,
  fieldNames: ReadonlySet<string>,
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
): ProviderInstanceConfig {
  const names = new Set(environment.map((variable) => variable.name));
  return withProviderEnvironment(instance, [
    ...(instance.environment ?? []).filter(
      (variable) => fieldNames.has(variable.name) && !names.has(variable.name),
    ),
    ...environment,
  ]);
}

/** The enabled, available provider that writes text such as titles: the chosen one, else the first. */
export function resolveTextGenerationProvider(
  instanceId: ProviderInstanceId,
  providers: ReadonlyArray<ServerProvider>,
): ServerProvider | undefined {
  const usable = providers.filter(
    (provider) =>
      provider.supportsTextGeneration !== false &&
      provider.enabled &&
      provider.availability !== "unavailable",
  );
  return usable.find((provider) => provider.instanceId === instanceId) ?? usable[0];
}

/**
 * The model a "use a separate model" switch starts from: the first of `candidates`, which come in
 * order of preference, that every target has, else the first the shown target has.
 */
export function chooseSeparateModel<Target>(input: {
  readonly candidates: readonly [ModelSelection, ...ModelSelection[]];
  readonly shownTarget: Target;
  readonly targetsLacking: (selection: ModelSelection) => readonly Target[];
}): ModelSelection {
  const { candidates, shownTarget, targetsLacking } = input;
  const usable = candidates.filter((selection) => selection.model !== "");
  return (
    usable.find((selection) => targetsLacking(selection).length === 0) ??
    usable.find((selection) => !targetsLacking(selection).includes(shownTarget)) ??
    candidates[0]
  );
}

type ProviderInstanceUpsert = Extract<ProviderInstanceMutation, { readonly operation: "upsert" }>;

/** The write that saves `next`. Turning off the text generation provider also resets that choice. */
export function planProviderInstanceUpdate(input: {
  readonly settings: Pick<ServerSettings, "textGenerators" | "textGenerationModelSelection">;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly instanceId: ProviderInstanceId;
  readonly previous: ProviderInstanceConfig;
  readonly next: ProviderInstanceConfig;
  readonly canWriteSettings: boolean;
}): {
  readonly patch: ServerSettingsPatch;
  readonly providerInstanceMutation: ProviderInstanceUpsert;
} {
  const { settings, providers, instanceId, previous, next } = input;
  const selectedId = settings.textGenerationModelSelection.instanceId;
  const resetsTextGeneration =
    input.canWriteSettings &&
    next.enabled === false &&
    resolveProviderInstanceEnabled(previous) &&
    textGeneratorForSelection(settings, selectedId) === undefined &&
    resolveTextGenerationProvider(selectedId, providers)?.instanceId === instanceId;
  return {
    patch: resetsTextGeneration
      ? { textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection }
      : {},
    providerInstanceMutation: { operation: "upsert", instanceId, instance: next },
  };
}

export type ProviderInstanceSave =
  /** `instance` is the server's redacted copy, safe to keep until the config stream catches up. */
  | { readonly saved: true; readonly instance: ProviderInstanceConfig | undefined }
  /** `error` is null when the save was interrupted, which needs no message. */
  | { readonly saved: false; readonly error: string | null };

export function settleProviderInstanceSave(
  result: AtomCommandResult<Pick<ServerSettings, "providerInstances">, unknown>,
  sent: ProviderInstanceUpsert,
  resolve: M = mSource,
): ProviderInstanceSave {
  if (result._tag === "Failure") {
    return { saved: false, error: providerInstanceFailureText(result, resolve) };
  }
  const instance = result.value.providerInstances?.[sent.instanceId];
  return providerInstanceFieldsDropped(sent.instance, instance)
    ? {
        saved: false,
        error: resolve(
          msg("This environment does not support this setting. Update T3 Code on it."),
        ),
      }
    : { saved: true, instance };
}

export function providerInstanceFailureText(
  result: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
  resolve: M = mSource,
): string | null {
  if (isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  return error instanceof Error
    ? (thrownErrorMessage(error, resolve) ?? error.message)
    : resolve(msg("The settings update failed."));
}

/** What confirming a delete, or a default instance's reset, asks. */
export function providerInstanceRemovalPrompt(
  { explicitInstance, driver, isDefault }: ProviderInstanceRow,
  resolve: M = mSource,
): { readonly question: string; readonly consequence: string } {
  const instance = explicitInstance ?? { driver };
  const provider = providerInstanceName(instance);
  const removed = msg("Its saved settings, including any custom command, will be removed.");
  if (!isDefault) {
    return {
      question: resolve(msg`Remove the ${{ provider }} provider?`),
      consequence: resolve(removed),
    };
  }
  const turnsOff =
    resolveProviderInstanceEnabled(instance) && !resolveProviderInstanceEnabled({ driver });
  return {
    question: resolve(msg`Reset the ${{ provider }} provider to its defaults?`),
    consequence: resolve(
      turnsOff
        ? msg(
            "Its saved settings, including any custom command, will be removed. It will also be turned off.",
          )
        : removed,
    ),
  };
}

/** The registry agent whose managed files a deleted instance may leave behind. */
export function removedInstanceManagedAgent(instance: ProviderInstanceConfig): string | null {
  if (
    instance.driver !== ACP_REGISTRY_DRIVER ||
    readProviderConfigText(instance.config, "source") === "local"
  ) {
    return null;
  }
  return readProviderConfigText(instance.config, "agentId");
}

/**
 * Why a provider's program didn't start, said next to the field that sets it. Null when that field
 * can't be the reason, where the environment's own message has to do.
 */
export function missingProviderProgram(
  provider: ServerProvider | undefined,
  config: unknown,
  resolve: M = mSource,
) {
  if (provider === undefined || provider.installed || provider.driver === "antigravity")
    return null;
  if (provider.driver === "codex" && readCodexSetupMode(config) === "managed") return null;
  if (readProviderConfigText(config, "serverUrl") !== null) return null;
  const definition = providerClients.get(provider.driver);
  if (definition === undefined) return null;
  const usual = deriveProviderSettingsFields(definition, config ?? {}, resolve).find(
    ({ key }) => key === "binaryPath",
  )?.placeholder;
  if (usual === undefined) return null;
  const configured = readProviderConfigText(config, "binaryPath") ?? usual;
  const isUsual = configured === usual;
  const command = `\`${configured}\``;
  const usualCommand = `\`${usual}\``;
  return {
    title: resolve(msg`Can't start ${{ command }}`),
    detail: isUsual
      ? resolve(msg`Install ${{ provider: definition.label }}, or enter the full path to it.`)
      : resolve(msg`Change the command, or clear it to use ${{ command: usualCommand }}.`),
    installCommand: isUsual ? definition.installCommand : undefined,
  };
}

export const signInKeyText = (key: ProviderSignInKey, resolve: M): ProviderSignInKey => ({
  ...key,
  label: packageFieldText(key.label, resolve),
  action: packageFieldText(key.action, resolve),
  choice: packageFieldText(key.choice, resolve),
  placeholder: packageFieldText(key.placeholder, resolve),
  ...(key.description === undefined
    ? {}
    : { description: packageFieldText(key.description, resolve) }),
});

export function describeProviderInstance(
  input: {
    readonly config: Pick<ServerConfig, "environment" | "managedPolicy" | "settings">;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly row: ProviderInstanceRow;
    /** From `selectedProjectIds`. */
    readonly projectIds: ReadonlyArray<ProjectId> | null;
  },
  resolve: M = mSource,
) {
  const { config, providers, row, projectIds } = input;
  const { managedPolicy, settings } = config;
  const { instanceId, driver } = row;
  const instance = row.explicitInstance ?? { driver };
  const definition = providerClients.get(driver);
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  const enablement = resolveProviderInstanceEnablement(
    settings,
    row,
    projectIds,
    config.environment.capabilities.projectProviderInstanceOverrides === true,
  );
  const key = definition?.signInKey;
  const environmentFieldNames = new Set(key === undefined ? [] : [key.name]);
  return {
    row,
    instance,
    name: providerInstanceName(instance),
    /** Undefined for a driver this build does not know: its configuration is only preserved. */
    definition,
    provider,
    enablement,
    /** Explains the switch when the project's choice needs it. */
    enablementNote:
      enablement.projectDenial === "no-checkout"
        ? resolve(
            msg`The selected project has no checkout on ${{ environment: config.environment.label }}.`,
          )
        : enablement.projectDenial === "unsupported"
          ? resolve(msg("This environment does not support this setting. Update T3 Code on it."))
          : enablement.mixed
            ? resolve(msg("On in some of this project's checkouts, off in others."))
            : enablement.overridden
              ? resolve(msg("Overridden for this project"))
              : undefined,
    summary: getProviderInstanceSummary(provider, enablement.enabled || enablement.mixed, resolve),
    versionLabel: installedProviderVersion(provider),
    enableDenial: managedProviderEnableDenial(managedPolicy, driver),
    locks: managedInstanceLocks(managedPolicy, driver, resolve),
    /** Set when the policy pins this very instance, so it can be neither deleted nor reset. */
    removalDenial:
      managedPolicy !== undefined &&
      isManagedSettingPath(managedPolicy, `providerInstances.${instanceId}`)
        ? resolve(msg`Managed by ${{ organization: managedPolicy.organization }}.`)
        : undefined,
    /** A managed Codex runtime takes its path and home from T3 Code, so it has no fields. */
    configFields:
      definition === undefined ||
      (driver === "codex" && readCodexSetupMode(instance.config) === "managed")
        ? []
        : deriveProviderSettingsFields(definition, instance.config ?? {}, resolve),
    hasCommandArguments:
      driver === ACP_REGISTRY_DRIVER &&
      readProviderConfigText(instance.config, "source") === "local",
    /** Used in place of a sign-in. */
    signInKey: key && signInKeyText(key, resolve),
    /** Variables without a dedicated field above. */
    environment: providerEnvironmentWithoutNames(instance.environment, environmentFieldNames),
    environmentFieldNames,
    withEnvironment: (environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>) =>
      withGenericProviderEnvironment(instance, environmentFieldNames, environment),
  };
}

export type ProviderInstanceDescription = ReturnType<typeof describeProviderInstance>;
