import type { ProjectIconColor } from "@t3tools/contracts/project";

/**
 * The colors that tell environments apart where only their icon shows. Neighbors in the list are
 * far apart in hue, because a taken color falls through to the next one. Left out are the red,
 * green and purple of pull requests, which sit on the same line, and gray, which means no color.
 */
export const ENVIRONMENT_COLORS = [
  "blue",
  "orange",
  "teal",
  "pink",
  "yellow",
  "sky",
  "lime",
] as const satisfies ReadonlyArray<ProjectIconColor>;

function preferredIndex(environmentId: string): number {
  // FNV-1a
  let hash = 0x811c9dc5;
  for (const character of environmentId) {
    hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193) >>> 0;
  }
  return hash % ENVIRONMENT_COLORS.length;
}

/**
 * A color for every known environment. Each gets the one its id picks. When several pick the same,
 * the first by id keeps it and the others take unused ones, so two share only once all are used.
 * A new environment therefore never recolors one that has its own pick to itself.
 */
export function environmentColors<Id extends string>(
  environmentIds: Iterable<Id>,
): ReadonlyMap<Id, ProjectIconColor> {
  const colors = new Map<Id, ProjectIconColor>();
  const used = new Set<number>();
  const contested: Id[] = [];
  for (const id of [...new Set(environmentIds)].sort()) {
    const index = preferredIndex(id);
    if (used.has(index)) {
      contested.push(id);
      continue;
    }
    used.add(index);
    colors.set(id, ENVIRONMENT_COLORS[index]!);
  }
  for (const id of contested) {
    const preferred = preferredIndex(id);
    const free = ENVIRONMENT_COLORS.map(
      (_, step) => (preferred + step) % ENVIRONMENT_COLORS.length,
    ).find((index) => !used.has(index));
    if (free !== undefined) used.add(free);
    colors.set(id, ENVIRONMENT_COLORS[free ?? preferred]!);
  }
  return colors;
}
