import type {
  ModelCapabilities,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
} from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  DEFAULT_SERVER_SETTINGS,
  type ProjectSettingsOverrides,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import * as Equal from "effect/Equal";

import { compatibleProviderOptionSelections, createModelSelection } from "./model.ts";

/** One named line of a provider's models, such as Opus, and a place in it. */
export interface ModelVersion {
  readonly family: string;
  readonly major: number;
  readonly minor: number;
}

/**
 * Strict on purpose: no catalog says which model replaces which, so an id that does not read exactly
 * as a family and a version belongs to no line. That leaves out Gemini, `gpt-5.5` and
 * `gpt-5.3-codex-spark`.
 */
const LINES: Readonly<Record<string, (slug: string) => ModelVersion | null>> = {
  claudeAgent: (slug) => {
    const match = /^claude-(opus|sonnet|haiku|fable)-(\d{1,2})(?:-(\d{1,2}))?$/u.exec(slug);
    return match && version(match[1]!, match[2]!, match[3]);
  },
  codex: (slug) => {
    const match = /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-(sol|terra|luna|astra)$/u.exec(slug);
    return match && version(match[3]!, match[1]!, match[2]);
  },
};

/** Models that look like part of a line but must not be moved to or from. */
const EXCEPTIONS: ReadonlySet<string> = new Set<string>([]);

const version = (family: string, major: string, minor = "0"): ModelVersion => ({
  family,
  major: Number(major),
  minor: Number(minor),
});

export const modelVersion = (driver: string, slug: string): ModelVersion | null =>
  Object.hasOwn(LINES, driver) && !EXCEPTIONS.has(slug) ? LINES[driver]!(slug) : null;

export const compareModelVersions = (left: ModelVersion, right: ModelVersion): number =>
  left.major - right.major || left.minor - right.minor;

/** Whether `to` is a later version of the same line as `from`. */
export function replacesModel(driver: string, from: string, to: string): boolean {
  const older = modelVersion(driver, from);
  const newer = modelVersion(driver, to);
  return (
    older !== null &&
    newer !== null &&
    older.family === newer.family &&
    compareModelVersions(newer, older) > 0
  );
}

const accepts = (descriptor: ProviderOptionDescriptor, { value }: ProviderOptionSelection) =>
  descriptor.type === "boolean"
    ? typeof value === "boolean"
    : descriptor.options.some((choice) => choice.id === value);

/** The same selection on another model, with every option that model also has. */
export function selectionOnModel(
  selection: ModelSelection,
  model: string,
  capabilities: ModelCapabilities | null,
): ModelSelection {
  const descriptors = capabilities?.optionDescriptors ?? [];
  const kept = (selection.options ?? []).filter((option) =>
    descriptors.some((descriptor) => descriptor.id === option.id && accepts(descriptor, option)),
  );
  return createModelSelection(
    selection.instanceId,
    model,
    kept.length === 0 ? undefined : compatibleProviderOptionSelections(descriptors, kept),
  );
}

const MODEL_SETTINGS = [
  "defaultModelSelection",
  "fallbackModelSelection",
  "textGenerationModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "speechPostProcessingModelSelection",
] as const satisfies ReadonlyArray<keyof ServerSettings>;
const PROJECT_MODEL_SETTINGS = [
  "defaultModelSelection",
  "textGenerationModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
] as const satisfies ReadonlyArray<keyof ProjectSettingsOverrides>;

/** What to save so that every chosen model goes through `move`, and how many choices that changes. */
export function settingsOnModel(
  settings: ServerSettings,
  move: (selection: ModelSelection) => ModelSelection | null,
): { readonly patch: ServerSettingsPatch; readonly changed: number } {
  const moved = (
    entry: ServerSettings | ProjectSettingsOverrides,
    keys: ReadonlyArray<(typeof MODEL_SETTINGS)[number]>,
  ) =>
    Object.fromEntries(
      keys.flatMap((key) => {
        const selection = (entry as Partial<ServerSettings>)[key];
        const next = selection && move(selection);
        return next ? [[key, next] as const] : [];
      }),
    );
  // A built-in default that nobody chose follows each release by itself.
  const own = moved(
    settings,
    MODEL_SETTINGS.filter((key) => !Equal.equals(settings[key], DEFAULT_SERVER_SETTINGS[key])),
  );
  const projects = Object.entries(settings.projectSettingsOverrides).flatMap(([id, entry]) => {
    const next = entry && moved(entry, PROJECT_MODEL_SETTINGS);
    // A patch replaces the whole entry of a project.
    return next && Object.keys(next).length > 0 ? [[id, { ...entry, ...next }, next] as const] : [];
  });
  return {
    patch: {
      ...own,
      ...(projects.length === 0
        ? {}
        : {
            projectSettingsOverrides: Object.fromEntries(
              projects.map(([id, entry]) => [id, entry]),
            ),
          }),
    },
    changed: projects.reduce(
      (count, [, , next]) => count + Object.keys(next).length,
      Object.keys(own).length,
    ),
  };
}
