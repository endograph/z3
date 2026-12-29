import { isBotThread } from "@t3tools/contracts/botThreads";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { memberThreadOf, type MultiplayerState } from "./multiplayer.ts";
import { withWatchedThreads } from "./threadWatches.ts";

const Filter = Schema.Struct({
  environments: Schema.Array(EnvironmentId),
  projects: Schema.Array(Schema.String),
  users: Schema.Array(Schema.String),
});
export type ThreadFilter = typeof Filter.Type;
export const defaultFilter: ThreadFilter = { environments: [], projects: [], users: ["me"] };
export const ThreadListFilters = Schema.Struct({
  // Preserve the single destination used by Compose and older clients.
  environmentId: Schema.NullOr(EnvironmentId),
  projectKey: Schema.NullOr(Schema.String),
  active: Schema.optional(Filter),
  saved: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String, filter: Filter }))),
});
export type ThreadListFilters = typeof ThreadListFilters.Type;
export const emptyList: ThreadListFilters = { environmentId: null, projectKey: null };
export function activeFilter(list: ThreadListFilters) {
  return (
    list.active ??
    (list.environmentId ? { ...defaultFilter, environments: [list.environmentId] } : defaultFilter)
  );
}
export function applyFilter(
  list: ThreadListFilters,
  active: ThreadFilter,
  name?: string,
): ThreadListFilters {
  return {
    environmentId: active.environments.length === 1 ? active.environments[0]! : null,
    projectKey: null,
    active,
    saved: name?.trim()
      ? [...(list.saved ?? []), { name: name.trim(), filter: active }]
      : (list.saved ?? []),
  };
}
/** Everyone's threads of one environment, which is what "View environment" shows on a phone. */
export const showEnvironment = (list: ThreadListFilters, environmentId: EnvironmentId) =>
  applyFilter(list, { environments: [environmentId], projects: [], users: [] });
function sameFilter(a: ThreadFilter, b: ThreadFilter) {
  return (["projects", "users", "environments"] as const).every(
    (k) => a[k].length === b[k].length && a[k].every((v) => b[k].some((x) => x === v)),
  );
}
export function workspaceMenus(
  draft: ThreadFilter,
  choices: ReturnType<typeof filterChoices>,
  labels: { me: string; everyone: string; allProjects: string; allEnvironments: string },
) {
  function menu<T extends string>(
    all: string,
    getSelected: (filter: ThreadFilter) => readonly T[],
    options: readonly { key: T; label: string; detail?: string | undefined }[],
    patch: (values: readonly T[]) => Partial<ThreadFilter>,
  ) {
    const selected = getSelected(draft);
    const names = options.filter((o) => selected.includes(o.key)).map((o) => o.label);
    const items = [
      { id: "all", title: all, on: !selected.length },
      ...options.map((o) => ({
        id: o.key,
        title: o.detail ? o.label + " · " + o.detail : o.label,
        on: selected.includes(o.key),
      })),
    ];
    return {
      value: selected.length ? names.join(", ") || String(selected.length) : all,
      items,
      select: (id: string, current = draft) => {
        const option = options.find((o) => o.key === id);
        return {
          ...current,
          ...patch(option ? toggleChoice(getSelected(current), option.key) : []),
        };
      },
    };
  }
  return {
    users: menu(
      labels.everyone,
      (f) => f.users,
      [{ key: "me", label: labels.me }, ...choices.users],
      (users) => ({ users }),
    ),
    environments: menu(
      labels.allEnvironments,
      (f) => f.environments,
      choices.environments.map((e) => ({ key: e.environmentId, label: e.label })),
      (environments) => ({ environments }),
    ),
    projects: menu(
      labels.allProjects,
      (f) => f.projects,
      choices.projects,
      (projects) => ({
        projects,
      }),
    ),
  };
}
export function workspaceSaveState(
  list: ThreadListFilters,
  draft: ThreadFilter,
  name: string | null,
  menus: ReturnType<typeof workspaceMenus>,
) {
  const used = new Set(list.saved?.map((s) => s.name.toLowerCase()));
  const base =
    [
      draft.projects.length && menus.projects.value,
      draft.environments.length && menus.environments.value,
      !sameFilter({ ...defaultFilter, users: draft.users }, defaultFilter) && menus.users.value,
    ]
      .filter(Boolean)
      .join(" · ") || menus.users.value;
  let suggestion = base;
  for (let n = 2; used.has(suggestion.toLowerCase()); n++) suggestion = base + " (" + n + ")";
  const resolvedName = name === null ? undefined : name.trim() || suggestion;
  const nameTaken = resolvedName !== undefined && used.has(resolvedName.toLowerCase());
  const canSave =
    !sameFilter(defaultFilter, draft) && !list.saved?.some((s) => sameFilter(s.filter, draft));
  return {
    suggestion,
    resolvedName,
    nameTaken,
    canSave,
    canApply: name === null || (canSave && !nameTaken),
  };
}
export function workspaceIndex(list: ThreadListFilters) {
  const active = activeFilter(list);
  if (sameFilter(active, defaultFilter)) return 0;
  const index = list.saved?.findIndex((s) => sameFilter(active, s.filter)) ?? -1;
  return index < 0 ? -1 : index + 1;
}
export function pageWorkspace(list: ThreadListFilters, dx: number, dy: number) {
  if (Math.abs(dx) < 32 || Math.abs(dx) < Math.abs(dy) * 1.5) return list;
  return adjacentWorkspace(list, dx);
}
export function adjacentWorkspace(list: ThreadListFilters, dx: number) {
  const saved = list.saved ?? [];
  if (!saved.length) return list;
  const index = Math.max(0, workspaceIndex(list));
  const next = (index + (dx < 0 ? 1 : -1) + saved.length + 1) % (saved.length + 1);
  return applyFilter(list, saved[next - 1]?.filter ?? defaultFilter);
}
export function removeWorkspace(list: ThreadListFilters, index: number) {
  const next = workspaceIndex(list) === index + 1 ? applyFilter(list, defaultFilter) : list;
  return { ...next, saved: list.saved?.filter((_, i) => i !== index) ?? [] };
}
function toggleChoice<T extends string>(values: readonly T[], value: T) {
  return values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
}
type People = ReadonlyMap<EnvironmentId, MultiplayerState>;
type Location = { readonly environmentId: EnvironmentId; readonly projectId: string };
const scoped = (environmentId: EnvironmentId, id: string) => JSON.stringify([environmentId, id]);
export function filterChoices(
  environments: readonly { environmentId: EnvironmentId; label: string }[],
  projects: readonly EnvironmentProject[],
  shared: People,
) {
  const counts = new Map<string, number>();
  for (const e of environments) counts.set(e.label, (counts.get(e.label) ?? 0) + 1);
  const numbers = new Map<string, number>();
  const named = environments.map((e) => {
    if (counts.get(e.label) === 1) return e;
    const n = (numbers.get(e.label) ?? 0) + 1;
    numbers.set(e.label, n);
    return { ...e, label: e.label + " (" + n + ")" };
  });
  const labels = new Map(named.map((e) => [e.environmentId, e.label]));
  const sorted = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
  return {
    environments: named,
    projects: projects
      .filter((p) => p.archivedAt == null && labels.has(p.environmentId))
      .map((p) => ({
        key: scoped(p.environmentId, p.id),
        label: p.title,
        detail: labels.get(p.environmentId),
      }))
      .sort(sorted),
    users: named
      .flatMap(({ environmentId, label }) => {
        const people = shared.get(environmentId)?.people;
        return (
          people?.members
            .filter((m) => !m.removed && m.id !== people.me)
            .map((m) => ({
              key: scoped(environmentId, m.id),
              label: "@" + m.name.replace(/^@+/, ""),
              detail: label,
            })) ?? []
        );
      })
      .sort(sorted),
  };
}
export function showInvitations(filter: ThreadFilter) {
  return (
    !filter.projects.length &&
    !filter.environments.length &&
    (!filter.users.length || filter.users.includes("me"))
  );
}
export function matchesLocation(filter: ThreadFilter, item: Location) {
  return (
    (!filter.environments.length || filter.environments.includes(item.environmentId)) &&
    (!filter.projects.length ||
      filter.projects.includes(scoped(item.environmentId, item.projectId)))
  );
}
export function filterOwnTasks<T extends Location>(filter: ThreadFilter, tasks: readonly T[]) {
  if (filter.users.length && !filter.users.includes("me")) return [];
  return filter.projects.length || filter.environments.length
    ? tasks.filter((t) => matchesLocation(filter, t))
    : tasks;
}
export function workspaceThreads(
  filter: ThreadFilter,
  threads: readonly EnvironmentThreadShell[],
  shared: People,
  watched: Parameters<typeof withWatchedThreads>[1],
) {
  const everyone = !filter.users.length;
  const me = everyone || filter.users.includes("me");
  const visible =
    everyone || (!shared.size && me)
      ? threads
      : threads.filter((thread) => {
          const state = shared.get(thread.environmentId);
          if (!state) return me;
          const owner =
            state.threads.get(thread.id)?.memberId ??
            memberThreadOf(state, thread.lineage.parentThreadId ?? thread.id).memberId;
          return owner === state.people.me
            ? me
            : filter.users.includes(scoped(thread.environmentId, owner));
        });
  const rows = me ? withWatchedThreads(visible, watched) : visible;
  return filter.projects.length || filter.environments.length
    ? rows.filter((t) => matchesLocation(filter, t))
    : rows;
}

/** Keep the bot shelf tied to the viewer, even when the list only shows another person. */
export function workspaceRows(
  filter: ThreadFilter,
  threads: readonly EnvironmentThreadShell[],
  shared: People,
  watched: Parameters<typeof withWatchedThreads>[1],
) {
  const rows = workspaceThreads(filter, threads, shared, watched);
  const botCandidates = workspaceThreads(
    defaultFilter,
    threads.filter((t) => isBotThread(t.source?.tags)),
    shared,
    watched.filter((w) => isBotThread(w.thread.source?.tags)),
  );
  return { threads: rows, botCandidates };
}
