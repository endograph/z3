/** What Z3 changes in one of upstream's catalogs, whose own files stay as upstream wrote them. */
export interface Z3Translations {
  readonly added?: Readonly<Record<string, unknown>>;
  /** `upstream` is the text that `z3` replaces, so a later change to it does not go unnoticed. */
  readonly changed?: Readonly<Record<string, { readonly upstream: unknown; readonly z3: unknown }>>;
  readonly removed?: ReadonlyArray<string>;
}

export function mergeZ3Translations(
  upstream: Readonly<Record<string, unknown>>,
  { added = {}, changed = {}, removed = [] }: Z3Translations,
): Record<string, unknown> {
  const merged = { ...upstream, ...added };
  for (const [key, { z3 }] of Object.entries(changed)) merged[key] = z3;
  for (const key of removed) delete merged[key];
  return merged;
}
