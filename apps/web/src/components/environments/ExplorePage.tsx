import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import {
  exploreSections,
  exploreTitles,
  exploreSummary,
} from "@t3tools/client-runtime/state/explore";
import { useGT, useMessages } from "gt-react";
import {
  CompassIcon,
  ServerIcon,
  FolderIcon,
  UserIcon,
  ChevronRightIcon,
  ArrowLeftIcon,
  SettingsIcon,
} from "lucide-react";
import { useState } from "react";
import { isElectron } from "~/env";
import { exploreAtom } from "~/state/explore";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SidebarInset } from "../ui/sidebar";
import { PullRequestSearchInput } from "../pullRequest/PullRequestListFilters";
import { MemberPill } from "../multiplayer/MemberProfile";
import { EnvironmentThreadRow } from "./EnvironmentThreadRow";
import { cn } from "~/lib/utils";

const icons = { environments: ServerIcon, people: UserIcon, projects: FolderIcon };

export function ExplorePage() {
  const gt = useGT();
  const m = useMessages();
  const items = useAtomValue(exploreAtom);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(30);
  const [key, setKey] = useState<string>();
  const chosen = items.find((item) => item.key === key);
  const sections = exploreSections(items, query);
  const current = chosen ?? sections[0]?.items[0];
  function list(group: ReturnType<typeof exploreSections>, detail = false) {
    return group.map(({ kind, items: entries }) => {
      const Icon = icons[kind];
      return (
        <section key={kind} className="mb-5">
          <h2 className="mb-1 px-3 text-xs font-medium text-muted-foreground">
            {m(exploreTitles[kind])} · {entries.length}
          </h2>
          {entries.map((item) => (
            <button
              type="button"
              key={item.key}
              onClick={() => {
                setLimit(30);
                setKey(item.key);
              }}
              aria-current={!detail && item === current ? "true" : undefined}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-start hover:bg-accent/60 aria-current:bg-accent"
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <bdi className="block truncate text-sm font-medium">{item.name}</bdi>
                <span className="block truncate text-xs text-muted-foreground">
                  {exploreSummary(item, m)}
                </span>
              </span>
              <ChevronRightIcon className="size-3.5 text-muted-foreground" />
            </button>
          ))}
        </section>
      );
    });
  }
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron}>
        <CompassIcon className="size-4" />
        <h1>{gt`Explore`}</h1>
        <Link
          className="ms-auto text-muted-foreground hover:text-foreground"
          aria-label={gt`Settings`}
          to="/settings/connections"
        >
          <SettingsIcon className="size-4" />
        </Link>
      </WorkspacePageHeader>
      <div className="@container flex min-h-0 flex-1">
        <div
          className={cn(
            "w-full overflow-y-auto p-3 @2xl:block @2xl:w-80 @2xl:shrink-0 @2xl:border-e",
            chosen && "hidden",
          )}
        >
          <div className="mb-5">
            <PullRequestSearchInput
              value={query}
              label={gt`Search`}
              placeholder={gt`Search`}
              onChange={(v) => {
                setQuery(v);
                setKey(undefined);
              }}
              onSubmit={setQuery}
            />
          </div>
          {list(sections)}
          {!sections.length && (
            <p className="px-3 text-sm text-muted-foreground">{gt`No results`}</p>
          )}
        </div>
        {current && (
          <div
            key={current.key}
            className={cn("min-w-0 flex-1 overflow-y-auto p-5 @2xl:block", !chosen && "hidden")}
          >
            <button
              type="button"
              className="mb-4 flex items-center gap-2 text-sm @2xl:hidden"
              onClick={() => setKey(undefined)}
            >
              <ArrowLeftIcon className="size-4" />
              {gt`Explore`}
            </button>
            <div className="mb-6 flex flex-wrap items-center gap-3 px-3">
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-lg font-semibold" dir="auto">
                  {current.name}
                </h2>
                <p className="text-sm text-muted-foreground">{exploreSummary(current, m)}</p>
              </div>
              {current.memberId && (
                <MemberPill
                  member={{ environmentId: current.environmentId, memberId: current.memberId }}
                  name={current.name}
                  unread={false}
                />
              )}
              {current.kind === "environments" && (
                <Link
                  className="text-sm text-primary hover:underline"
                  to="/environments/$environmentId"
                  params={{ environmentId: current.environmentId }}
                >{gt`Open environment`}</Link>
              )}
            </div>
            {list(exploreSections(items, "", current), true)}
            <h2 className="mb-2 px-3 text-xs font-medium text-muted-foreground">{gt`Threads`}</h2>
            {current.rows.length === 0 ? (
              <p className="px-3 text-sm text-muted-foreground">{gt`No threads`}</p>
            ) : (
              current.rows
                .slice(0, limit)
                .map((row) => <EnvironmentThreadRow key={row.thread.id} row={row} />)
            )}
            {current.rows.length > limit && (
              <button
                type="button"
                className="px-3 py-2 text-sm text-primary hover:underline"
                onClick={() => setLimit((n) => n + 30)}
              >{gt`Show more`}</button>
            )}
          </div>
        )}
      </div>
    </SidebarInset>
  );
}
