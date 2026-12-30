import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export function useOwn<Item extends { readonly environmentId: EnvironmentId }>(
  items: ReadonlyArray<Item>,
): ReadonlyArray<Item> {
  return items;
}
