import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { rawAsset } from "../rawAsset.ts";

const GITHUB_COMMONS = "github-commons";

// Claude and Codex both read this manifest, and its name keeps these skills apart from people's own.
const FILES = [
  [".claude-plugin/plugin.json", () => '{ "name": "z3" }\n'],
  [
    `skills/${GITHUB_COMMONS}/SKILL.md`,
    () => rawAsset("multiplayer/skills/github-commons/SKILL.raw.md"),
  ],
  [
    `skills/${GITHUB_COMMONS}/manifest.json`,
    () => rawAsset("multiplayer/skills/github-commons/manifest.raw.json"),
  ],
] as const;

/** The plugin folder with the skills Z3 brings to a commons. Undefined in a personal environment. */
export const pluginDirectory = Context.Reference<string | undefined>(
  "t3/multiplayer/CommonsSkills/pluginDirectory",
  { defaultValue: () => undefined },
);

/** The folder in a plugin that holds its skills, for agents that take skill folders. */
export const skillsDirectory = (plugin: string) => `${plugin}/skills`;

/** Writes this version's skills into a folder that only T3 Code writes to. */
export const install = Effect.fn("CommonsSkills.install")(
  function* (stateDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const plugin = path.join(stateDir, "commons-skills");
    for (const [file, contents] of FILES) {
      yield* writeFileStringAtomically({ filePath: path.join(plugin, file), contents: contents() });
    }
    return yield* fs.realPath(plugin);
  },
  Effect.catch((cause) =>
    Effect.logWarning("The skills for a commons could not be written.", { cause }).pipe(
      Effect.as(undefined),
    ),
  ),
);

export const isBundled = ({ path }: Pick<ServerProviderSkill, "path">, plugin: string) =>
  path.startsWith(`${plugin}/`);

/** Whether someone installed a skill of the same name, which then replaces the one Z3 brings. */
export const isReplaced = (
  skills: ReadonlyArray<Pick<ServerProviderSkill, "name" | "path">>,
  plugin: string,
) =>
  skills.some(
    (skill) =>
      (skill.name === GITHUB_COMMONS || skill.name.endsWith(`:${GITHUB_COMMONS}`)) &&
      !isBundled(skill, plugin),
  );
