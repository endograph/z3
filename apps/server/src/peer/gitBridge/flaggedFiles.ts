/**
 * Files that a tool reads or runs without being asked for them by name, or that steer agents.
 * Each kind is a separate rule so a capped list can show some of every kind.
 */
const rules: ReadonlyArray<RegExp> = [
  // Agents
  /(^|\/)(?:\.(?:claude|codex|cursor|agents|gemini|kiro|opencode|windsurf|roo|clinerules|continue|junie|grok|pi|t3)\/|\.github\/(?:copilot-instructions\.md$|(?:instructions|prompts|agents|chatmodes|skills)\/)|(?:AGENTS(?:\.override)?\.md|CLAUDE(?:\.local)?\.md|GEMINI\.md|SKILL\.md|\.?mcp\.json|t3\.json|opencode\.jsonc?|\.cursorrules|\.windsurfrules|\.clinerules|\.goosehints|\.aider\.conf\.yml)$)/i,
  // Continuous integration
  /(^|\/)(?:\.github\/(?:workflows|actions)\/|\.(?:circleci|gitlab|gitea|forgejo|buildkite|woodpecker|azure-pipelines|teamcity)\/|(?:action\.ya?ml|\.gitlab-ci\.ya?ml|azure-pipelines\.ya?ml|bitbucket-pipelines\.yml|\.travis\.yml|\.drone\.ya?ml|\.woodpecker\.ya?ml|\.?appveyor\.yml|cloudbuild\.ya?ml|Jenkinsfile)$)/i,
  // Git, hooks and shells
  /(^|\/)(?:\.(?:husky|githooks)\/|(?:\.pre-commit-(?:config|hooks)\.yaml|\.?lefthook(?:-local)?\.(?:ya?ml|toml|json)|\.lintstagedrc(?:\.[a-z]+)?|lint-staged\.config\.[a-z]+|\.gitmodules|\.gitattributes|\.gitconfig|\.lfsconfig|\.envrc|\.tool-versions|\.?mise\.toml)$)/i,
  // Editors and dev containers
  /(^|\/)(?:\.(?:vscode|idea|zed|devcontainer|fleet)\/|(?:\.devcontainer\.json|[^/]+\.code-workspace|\.exrc|\.nvimrc|\.nvim\.lua|\.dir-locals\.el)$)/i,
  // Package managers
  /(^|\/)(?:\.(?:yarn|cargo|mvn|bundle)\/|(?:package\.json|\.npmrc|\.yarnrc(?:\.yml)?|\.?pnpmfile\.[cm]?js|pnpm-workspace\.yaml|bunfig\.toml|\.bazelrc|pip\.conf|setup\.(?:py|cfg)|pyproject\.toml|conftest\.py|sitecustomize\.py|[^/]+\.pth|build\.rs|Gemfile|composer\.json|gradle-wrapper\.properties|[^/]+\.gradle(?:\.kts)?|gradlew(?:\.bat)?|mvnw(?:\.cmd)?)$)/i,
  // Task runners and containers
  /(^|\/)(?:(?:GNU)?makefile|[^/]+\.mk|\.?justfile|Taskfile(?:\.dist)?\.ya?ml|Rakefile|CMakeLists\.txt|(?:Docker|Container)file(?:\.[^/]+)?|[^/]+\.dockerfile|(?:docker-)?compose(?:\.[^/]+)?\.ya?ml|Vagrantfile|Tiltfile|Procfile|flake\.nix|shell\.nix|default\.nix)$/i,
];

/** Flagged for what the file is rather than for its name: a symlink or submodule, or an LFS pointer. */
export type ContentKind = "link" | "lfs";

export const flaggedKind = (file: string): number | undefined => {
  const kind = rules.findIndex((rule) => rule.test(file));
  return kind === -1 ? undefined : kind;
};

const MAX_LISTED = 50;
const MAX_NAME_LENGTH = 300;

/** The commons chooses these names and how many there are, so what an agent reads is bounded. */
export const capNames = (names: readonly string[]): string[] =>
  names
    .slice(0, MAX_LISTED)
    .map((name) =>
      name.length > MAX_NAME_LENGTH ? name.slice(0, MAX_NAME_LENGTH).toWellFormed() + "…" : name,
    );

/**
 * Takes turns between kinds, the files nearest the root first, so many harmless files of one kind
 * cannot push the one that matters off a capped list.
 */
export const capFlagged = (flagged: ReadonlyMap<string, number | ContentKind>): string[] => {
  const depth = (file: string) => file.split("/").length;
  const kinds = new Map<number | ContentKind, string[]>();
  for (const [file, kind] of flagged) {
    const files = kinds.get(kind);
    if (files) files.push(file);
    else kinds.set(kind, [file]);
  }
  const queues = [...kinds.values()].map((files) => files.toSorted((a, b) => depth(a) - depth(b)));
  const listed: string[] = [];
  for (let i = 0; listed.length < Math.min(flagged.size, MAX_LISTED); i++) {
    for (const queue of queues) if (queue[i] !== undefined) listed.push(queue[i]!);
  }
  return capNames(listed);
};
