import { isBotThread } from "@t3tools/contracts/botThreads";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SavedChatWorkspace } from "@t3tools/contracts/settings";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { memberThreadOf, type MultiplayerState } from "./multiplayer.ts";
import { withWatchedThreads } from "./threadWatches.ts";

const Group = Schema.Struct({
  environments: Schema.Array(EnvironmentId),
  projects: Schema.Array(Schema.String),
  users: Schema.Array(Schema.String),
});
type FilterGroup = typeof Group.Type;
// The first group keeps existing single-group workspace preferences readable.
const Filter = Schema.Struct({ ...Group.fields, or: Schema.optional(Schema.Array(Group)) });
export type ThreadFilter = typeof Filter.Type;
export const defaultFilter: ThreadFilter = { environments: [], projects: [], users: ["me"] };
export const ThreadListFilters = Schema.Struct({
  // Preserve the single destination used by Compose and older clients.
  environmentId: Schema.NullOr(EnvironmentId),
  projectKey: Schema.NullOr(Schema.String),
  active: Schema.optional(Filter),
  activeServerKey: Schema.optional(Schema.String),
  saved: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        filter: Filter,
        serverKey: Schema.optional(Schema.String),
        serverId: Schema.optional(EnvironmentId),
        serverLabel: Schema.optional(Schema.String),
      }),
    ),
  ),
});
export type ThreadListFilters = typeof ThreadListFilters.Type;
export const emptyList: ThreadListFilters = { environmentId: null, projectKey: null };
export function activeFilter(list: ThreadListFilters) {
  return (
    list.active ??
    (list.environmentId ? { ...defaultFilter, environments: [list.environmentId] } : defaultFilter)
  );
}
function filterGroups({ or, ...first }: ThreadFilter): readonly FilterGroup[] {
  return [first, ...(or ?? [])];
}
function combineGroups(groups: readonly FilterGroup[]): ThreadFilter {
  const [first = defaultFilter, ...or] = groups;
  return or.length ? { ...first, or } : first;
}
export function applyFilter(
  list: ThreadListFilters,
  active: ThreadFilter,
  name?: string,
  serverKey?: string,
): ThreadListFilters {
  return {
    environmentId:
      active.environments.length === 1 &&
      (!active.or ||
        active.or.every(
          (g) => g.environments.length === 1 && g.environments[0] === active.environments[0],
        ))
        ? active.environments[0]!
        : null,
    projectKey: null,
    active,
    ...(serverKey ? { activeServerKey: serverKey } : {}),
    saved: name?.trim()
      ? [...(list.saved ?? []), { name: name.trim(), filter: active }]
      : (list.saved ?? []),
  };
}
/** Everyone's threads of one environment, which is what "View environment" shows on a phone. */
export const showEnvironment = (list: ThreadListFilters, environmentId: EnvironmentId) =>
  applyFilter(list, { environments: [environmentId], projects: [], users: [] });
function sameFilter(a: ThreadFilter, b: ThreadFilter) {
  if (!a.or?.length && !b.or?.length) return sameGroup(a, b);
  const left = filterGroups(a);
  const right = filterGroups(b);
  return (
    left.every((g) => right.some((h) => sameGroup(g, h))) &&
    right.every((g) => left.some((h) => sameGroup(g, h)))
  );
}
function sameGroup(a: FilterGroup, b: FilterGroup) {
  return (["projects", "users", "environments"] as const).every(
    (k) => a[k].length === b[k].length && a[k].every((v) => b[k].some((x) => x === v)),
  );
}
export function workspaceMenus(
  draft: FilterGroup,
  choices: ReturnType<typeof filterChoices>,
  labels: { me: string; everyone: string; allProjects: string; allEnvironments: string },
) {
  function menu<T extends string>(
    all: string,
    getSelected: (filter: FilterGroup) => readonly T[],
    options: readonly {
      key: T;
      label: string;
      detail?: string | undefined;
      offline?: boolean | undefined;
    }[],
    patch: (values: readonly T[]) => Partial<FilterGroup>,
  ) {
    const selected = getSelected(draft);
    const names = options.filter((o) => selected.includes(o.key)).map((o) => o.label);
    const items = [
      { id: "all", title: all, on: !selected.length, offline: false },
      ...options.map((o) => ({
        id: o.key,
        title: o.detail ? o.label + " · " + o.detail : o.label,
        on: selected.includes(o.key),
        offline: o.offline ?? false,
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
export function editableGroups(filter: ThreadFilter = defaultFilter) {
  return filterGroups(filter).map((group, key) => ({ key, group }));
}
type EditableGroups = ReturnType<typeof editableGroups>;
export function addFilterGroup(current: EditableGroups) {
  return [...current, { key: (current.at(-1)?.key ?? -1) + 1, group: defaultFilter }];
}
export function workspaceSaveState(
  list: ThreadListFilters,
  entries: EditableGroups,
  name: string | null,
  choices: ReturnType<typeof filterChoices>,
  labels: Parameters<typeof workspaceMenus>[2],
) {
  const used = new Set(list.saved?.map((s) => s.name.toLowerCase()));
  const groups = entries.map((entry) => entry.group);
  const draft = combineGroups(
    groups.filter((g, i) => groups.findIndex((other) => sameGroup(g, other)) === i),
  );
  const sections = entries.map(({ group, key }) => {
    const menus = workspaceMenus(group, choices, labels);
    const summary =
      [
        group.projects.length && menus.projects.value,
        group.environments.length && menus.environments.value,
        !sameGroup({ ...defaultFilter, users: group.users }, defaultFilter) && menus.users.value,
      ]
        .filter(Boolean)
        .join(" · ") || menus.users.value;
    const rows = [menus.users, menus.environments, menus.projects].map((menu) => ({
      ...menu,
      select: (id: string) => (current: EditableGroups) =>
        current.map((entry) =>
          entry.key === key ? { key, group: menu.select(id, entry.group) } : entry,
        ),
    }));
    return {
      key,
      remove: (current: EditableGroups) => current.filter((entry) => entry.key !== key),
      rows,
      summary,
      includesMe: group.users.includes("me"),
    };
  });
  const base = sections.map((section) => section.summary).join(" + ");
  let suggestion = base;
  for (let n = 2; used.has(suggestion.toLowerCase()); n++) suggestion = base + " (" + n + ")";
  const resolvedName = name === null ? undefined : name.trim() || suggestion;
  const nameTaken = resolvedName !== undefined && used.has(resolvedName.toLowerCase());
  const canSave =
    !sameFilter(defaultFilter, draft) && !list.saved?.some((s) => sameFilter(s.filter, draft));
  return {
    draft,
    apply: () =>
      !resolvedName && list.activeServerKey && sameFilter(activeFilter(list), draft)
        ? list
        : applyFilter(list, draft, resolvedName),
    sections,
    suggestion,
    resolvedName,
    nameTaken,
    canSave,
    canApply: name === null || (canSave && !nameTaken),
  };
}
export function workspaceIndex(list: ThreadListFilters) {
  if (list.activeServerKey) {
    const index = list.saved?.findIndex((w) => w.serverKey === list.activeServerKey) ?? -1;
    return index < 0 ? -1 : index + 1;
  }
  const active = activeFilter(list);
  if (sameFilter(active, defaultFilter)) return 0;
  const index = list.saved?.findIndex((s) => !s.serverKey && sameFilter(active, s.filter)) ?? -1;
  return index < 0 ? -1 : index + 1;
}
export function workspaceLabel(list: ThreadListFilters, labels: { home: string; custom: string }) {
  const index = workspaceIndex(list);
  return index === 0 ? labels.home : (list.saved?.[index - 1]?.name ?? labels.custom);
}
export const commonsFilter = (environmentId: EnvironmentId): ThreadFilter => ({
  ...defaultFilter,
  environments: [environmentId],
});

type Workspace = NonNullable<ThreadListFilters["saved"]>[number];
type WorkspaceOption = Workspace & { id: string; commons: boolean };

/** Online commons are choices only. Never write them into saved filters. */
export function workspaceOptions(
  list: ThreadListFilters,
  presentations: ReadonlyMap<EnvironmentId, EnvironmentPresentation>,
  invited: { has(id: EnvironmentId): boolean },
) {
  const options: WorkspaceOption[] = (list.saved ?? []).map((workspace) => ({
    ...workspace,
    id: workspace.serverKey ? "workspace:" + workspace.serverKey : "local:" + workspace.name,
    commons: false,
  }));
  for (const [id, { connection, serverConfig, entry }] of presentations) {
    if (connection.phase !== "connected" || !serverConfig?.environment.commons || invited.has(id))
      continue;
    options.push({
      id: "commons:" + id,
      name: entry.target.label,
      commons: true,
      filter: commonsFilter(id),
    });
  }
  const index = workspaceIndex({ ...list, saved: options });
  return { options, index, selected: options[index - 1] };
}

export function removeWorkspace(list: ThreadListFilters, index: number) {
  if (list.saved?.[index]?.serverKey) return list;
  const next = workspaceIndex(list) === index + 1 ? applyFilter(list, defaultFilter) : list;
  return { ...next, saved: list.saved?.filter((_, i) => i !== index) ?? [] };
}
function toggleChoice<T extends string>(values: readonly T[], value: T) {
  return values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
}
type People = ReadonlyMap<EnvironmentId, MultiplayerState>;
type Location = { readonly environmentId: EnvironmentId; readonly projectId: string };
const scoped = (environmentId: EnvironmentId, id: string) => JSON.stringify([environmentId, id]);
/** The device caches the last filters it chose. Only a snapshot from their owner can delete them. */
export function syncChatWorkspaces(
  list: ThreadListFilters,
  configs: ReadonlyMap<
    EnvironmentId,
    {
      environment: { label: string };
      settings: { chatWorkspaces: readonly SavedChatWorkspace[] };
    }
  >,
  catalog?: { readonly isReady: boolean; readonly entries: ReadonlyMap<EnvironmentId, unknown> },
): ThreadListFilters {
  const local = (list.saved ?? []).filter((w) => !w.serverKey);
  const remote = (list.saved ?? []).filter((w) => w.serverKey);
  const incoming = [...configs].flatMap(([environmentId, config]) =>
    config.settings.chatWorkspaces.map((workspace) => ({
      serverKey: scoped(environmentId, workspace.id),
      serverId: environmentId,
      serverLabel: config.environment.label,
      name: workspace.name,
      filter: combineGroups(
        workspace.groups.map((group) => ({
          environments: group.environments,
          projects: group.projects.map((p) => scoped(p.environmentId, p.projectId)),
          users: group.users.map((u) => (u === "me" ? u : scoped(u.environmentId, u.memberId))),
        })),
      ),
    })),
  );
  const saved = [
    ...local,
    ...incoming,
    ...remote.filter(
      (w) =>
        w.serverId &&
        !configs.has(w.serverId) &&
        (!catalog?.isReady || catalog.entries.has(w.serverId)),
    ),
  ];
  if (Equal.equals(list.saved ?? [], saved)) return list;
  const next = { ...list, saved };
  if (!list.activeServerKey) return next;
  const active = saved.find((w) => w.serverKey === list.activeServerKey);
  return applyFilter(next, active?.filter ?? defaultFilter, undefined, active?.serverKey);
}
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
        offline: p.offline,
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
  return filterGroups(filter).some(
    (group) => !group.projects.length && !group.environments.length && includesMe(group),
  );
}
function includesMe(group: FilterGroup) {
  return !group.users.length || group.users.includes("me");
}
export function matchesLocation(filter: FilterGroup, item: Location) {
  return (
    (!filter.environments.length || filter.environments.includes(item.environmentId)) &&
    (!filter.projects.length ||
      filter.projects.includes(scoped(item.environmentId, item.projectId)))
  );
}
export function filterOwnTasks<T extends Location>(filter: ThreadFilter, tasks: readonly T[]) {
  const groups = filterGroups(filter).filter(includesMe);
  if (groups.some((g) => !g.projects.length && !g.environments.length)) return tasks;
  return tasks.filter((t) => groups.some((g) => matchesLocation(g, t)));
}
export function workspaceThreads(
  filter: ThreadFilter,
  threads: readonly EnvironmentThreadShell[],
  shared: People,
  watched: Parameters<typeof withWatchedThreads>[1],
) {
  const groups = filterGroups(filter);
  const mine = groups.filter(includesMe);
  const allLocations = (g: FilterGroup) => !g.projects.length && !g.environments.length;
  const visible = groups.some(
    (g) => allLocations(g) && (!g.users.length || (!shared.size && includesMe(g))),
  )
    ? threads
    : threads.filter((thread) => {
        const state = shared.get(thread.environmentId);
        if (!state) return mine.some((g) => matchesLocation(g, thread));
        const owner =
          state.threads.get(thread.id)?.memberId ??
          memberThreadOf(state, thread.lineage.parentThreadId ?? thread.id).memberId;
        if (owner === state.people.me) return mine.some((g) => matchesLocation(g, thread));
        const user = scoped(thread.environmentId, owner);
        return groups.some(
          (g) => (!g.users.length || g.users.includes(user)) && matchesLocation(g, thread),
        );
      });
  if (!mine.length || !watched.length) return visible;
  return withWatchedThreads(
    visible,
    mine.some(allLocations)
      ? watched
      : watched.filter(({ thread }) => mine.some((g) => matchesLocation(g, thread))),
  );
}

/** Keep the bot shelf tied to the viewer, even when the list only shows another person. */
export function workspaceRows(
  filter: ThreadFilter,
  threads: readonly EnvironmentThreadShell[],
  shared: People,
  watched: Parameters<typeof withWatchedThreads>[1],
  /** Bots under a captain, which `threads` leaves out. */
  takenOverBots: readonly EnvironmentThreadShell[] = [],
) {
  const rows = workspaceThreads(filter, threads, shared, watched);
  const botCandidates = workspaceThreads(
    defaultFilter,
    [...threads.filter((t) => isBotThread(t.source?.tags)), ...takenOverBots],
    shared,
    watched.filter((w) => isBotThread(w.thread.source?.tags)),
  );
  return { threads: rows, botCandidates };
}

export function workspaceProjectScope(
  filter: ThreadFilter,
  projects: readonly EnvironmentProject[],
) {
  const groups = filterGroups(filter);
  const unrestricted = groups.some((group) => !group.projects.length && !group.environments.length);
  const refs = projects.map((project) => ({
    environmentId: project.environmentId,
    projectId: project.id,
  }));
  const scope = unrestricted
    ? refs
    : refs.filter((ref) => groups.some((group) => matchesLocation(group, ref)));
  const keys = (items: readonly Location[]) =>
    new Set(items.map((ref) => ref.environmentId + ":" + ref.projectId));
  const own = filterOwnTasks(filter, refs);
  return {
    refs: scope,
    singleProject:
      !unrestricted &&
      scope.length === 1 &&
      projects.some(
        (p) =>
          !p.archivedAt &&
          p.environmentId === scope[0]?.environmentId &&
          p.id === scope[0]?.projectId,
      )
        ? scope[0]
        : null,
    keys: unrestricted ? null : keys(scope),
    draftKeys: own === refs ? null : keys(own),
  };
}

export function quickWorkspaceFilter(
  environments: readonly { environmentId: EnvironmentId }[],
  excluded: ReadonlySet<EnvironmentId>,
  projects: readonly Location[],
): ThreadFilter {
  return {
    ...defaultFilter,
    environments: excluded.size
      ? environments.map((e) => e.environmentId).filter((id) => !excluded.has(id))
      : [],
    projects: projects.map((p) => scoped(p.environmentId, p.projectId)),
  };
}
