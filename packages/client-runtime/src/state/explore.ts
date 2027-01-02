import { msg, plural, part, type M } from "gt-i18n";
import { SIGNED_OUT } from "../ownSignIn.ts";
import { memberHandle } from "./threadWatches.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MemberId } from "@t3tools/contracts/multiplayer";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { AVAILABLE_CONNECTION_STATE } from "../connection/model.ts";
import type { createEnvironmentPresentationAtoms } from "./presentation.ts";
import type { EnvironmentShellStatus } from "./environmentShells.ts";
import {
  createEnvironmentPageAtoms,
  environmentAvailability,
  type EnvironmentPageRow,
  type EnvironmentAvailability,
} from "./environmentPage.ts";
import { threadRuntimeIsActive, type EnvironmentProject } from "./models.ts";

const exploreKinds = ["environments", "people", "projects"] as const;
type ExploreKind = (typeof exploreKinds)[number];
interface ExploreItem {
  key: string;
  kind: ExploreKind;
  environmentId: EnvironmentId;
  environment: string;
  name: string;
  memberId?: MemberId;
  status: EnvironmentAvailability;
  rows: readonly EnvironmentPageRow[];
  working: number;
}

export function createExploreAtom<E>(
  input: Omit<Parameters<typeof createEnvironmentPageAtoms>[0], "graphAtom"> & {
    catalog: Pick<
      Parameters<typeof createEnvironmentPresentationAtoms<E>>[0],
      "catalogValueAtom" | "stateAtom"
    >;
    presentations: Pick<
      ReturnType<typeof createEnvironmentPresentationAtoms>,
      "connectionPhaseAtom"
    >;
    statusAtom: (id: EnvironmentId) => Atom.Atom<EnvironmentShellStatus>;
    idsAtom: Atom.Atom<readonly EnvironmentId[]>;
    projectsAtom: Atom.Atom<readonly EnvironmentProject[]>;
  },
) {
  const rowsFor = createEnvironmentPageAtoms(input);
  return Atom.make((get) => {
    const catalog = get(input.catalog.catalogValueAtom);
    const projects = groupBy(get(input.projectsAtom), (p) => p.environmentId);
    const items: ExploreItem[] = [];
    for (const environmentId of get(input.idsAtom)) {
      const entry = catalog.entries.get(environmentId);
      if (!entry) continue;
      const environment = entry.target.label;
      const status = environmentAvailability(
        get(input.presentations.connectionPhaseAtom(environmentId)),
        get(input.statusAtom(environmentId)),
        AsyncResult.getOrElse(
          get(input.catalog.stateAtom(environmentId)),
          () => AVAILABLE_CONNECTION_STATE,
        ),
      );
      const rows = get(rowsFor(environmentId));
      const add = (
        kind: ExploreKind,
        id: string,
        name: string,
        subset: readonly EnvironmentPageRow[] = [],
        memberId?: MemberId,
      ) => {
        items.push({
          kind,
          key: JSON.stringify([environmentId, kind, id]),
          name,
          environment,
          environmentId,
          status,
          rows: subset,
          ...(memberId ? { memberId } : {}),
          working:
            status === "online"
              ? subset.filter(
                  ({ thread }) =>
                    threadRuntimeIsActive(thread.runtime) ||
                    thread.remoteWorking ||
                    thread.hasWorkingDescendant,
                ).length
              : 0,
        });
      };
      add("environments", environmentId, environment, rows);
      const people = get(input.multiplayerAtom(environmentId))?.people;
      if (people) {
        const byMember = groupBy(rows, (r) => r.member?.id);
        for (const member of people.members) {
          if (!member.removed && member.id !== people.me)
            add("people", member.id, memberHandle(member.name), byMember.get(member.id), member.id);
        }
      }
      const byProject = groupBy(rows, (r) => r.thread.projectId);
      for (const project of projects.get(environmentId) ?? []) {
        if (!project.isScratch)
          add("projects", project.id, project.title, byProject.get(project.id));
      }
    }
    return items.sort(
      (a, b) =>
        Number(b.status === "online") - Number(a.status === "online") ||
        b.working - a.working ||
        a.name.localeCompare(b.name),
    );
  });
}

export function exploreSections(
  items: readonly ExploreItem[],
  query: string,
  selected?: ExploreItem,
) {
  const search = query.trim().toLowerCase();
  return exploreKinds.flatMap((kind) => {
    const matches = items.filter(
      (item) =>
        item.kind === kind &&
        (selected
          ? item.environmentId === selected.environmentId &&
            (selected.kind === "environments" ? kind !== "environments" : kind === "environments")
          : item.name.toLowerCase().includes(search) ||
            item.environment.toLowerCase().includes(search)),
    );
    return matches.length ? [{ kind, items: matches }] : [];
  });
}

export const exploreTitles = {
  environments: msg("Environments"),
  people: msg("People"),
  projects: msg("Projects"),
};
const exploreStatuses = {
  online: msg("Online"),
  offline: msg("Offline"),
  connecting: msg("Reconnecting"),
  syncing: msg("Syncing"),
  "signed-out": SIGNED_OUT,
  ended: msg("Access ended"),
};
export function exploreSummary(item: ExploreItem, m: M) {
  const count = item.rows.length;
  const scope = item.kind === "environments" ? m(exploreStatuses[item.status]) : item.environment;
  return [
    scope,
    m(
      msg`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`,
    ),
    ...(item.working ? [m(msg`${{ count: item.working }} working`)] : []),
  ].join(" · ");
}

function groupBy<A, K>(values: readonly A[], key: (value: A) => K) {
  const groups = new Map<K, A[]>();
  for (const value of values) {
    const id = key(value);
    const group = groups.get(id);
    if (group) group.push(value);
    else groups.set(id, [value]);
  }
  return groups;
}
