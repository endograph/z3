interface QueriedProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repositoryIdentity?: { readonly canonicalKey: string } | null | undefined;
}

/** Whether every word of `query` is in a project's title, folder, repository or ID. */
export const projectMatcher = (query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return ({ id, title, workspaceRoot, repositoryIdentity }: QueriedProject): boolean => {
    const text = [title, workspaceRoot, repositoryIdentity?.canonicalKey ?? "", id]
      .join("\n")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  };
};
