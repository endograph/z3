import type { EnvironmentPageRow } from "@t3tools/client-runtime/state/environment-page";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { signInToAgain } from "@t3tools/client-runtime/own-sign-in";
import { memberOf } from "@t3tools/client-runtime/state/multiplayer";
import { ACCESS_ENDED } from "@t3tools/client-runtime/state/thread-access";
import { settledShelfFrontier } from "@t3tools/client-runtime/state/threads";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { foldSearchText } from "@t3tools/shared/path";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  LinkIcon,
  MessagesSquareIcon,
  PlusIcon,
  SquarePenIcon,
  UnplugIcon,
  UserIcon,
  UserPlusIcon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { pickHomeProject } from "~/homeDraft";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { copyEnvironmentLink } from "~/lib/copyEnvironmentLink";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { useEnvironmentAvailability, useEnvironmentPageRows } from "~/state/environmentPage";
import { useEnvironment, useEnvironmentLabel, useEnvironmentMachine } from "~/state/environments";
import { useIsInvited, useMultiplayer } from "~/state/multiplayer";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "~/state/olderSettledShelf";
import { useThreadSearch } from "~/state/queries";
import { useEnvironmentScope } from "~/state/session";
import { useEnvironmentShellHasSnapshot } from "~/state/shell";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { SignInAgainButton } from "../multiplayer/SignInAgain";
import { MemberLinkSettings } from "../multiplayer/MemberLinkControls";
import { shareCommonsDialog } from "../multiplayer/shareCommonsDialogState";
import { SharedEnvironmentNote } from "../multiplayer/SharedEnvironmentNote";
import { PageEmptyState } from "../PageEmptyState";
import { PullRequestCompactFilterMenu } from "../pullRequest/PullRequestCompactFilterMenu";
import { PullRequestSearchInput } from "../pullRequest/PullRequestListFilters";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { EnvironmentStatus } from "./EnvironmentStatus";
import { EnvironmentThreadRow } from "./EnvironmentThreadRow";

export interface EnvironmentPageSearch {
  readonly q?: string;
  readonly person?: string;
}

const EVERYONE = "";
const isSettled = ({ settledOverride }: EnvironmentPageRow["thread"]) =>
  settledOverride === "settled";
const SETTLED_STEP = 25;

/** Every thread of one environment, and in a commons everyone's. */
export function EnvironmentPage({
  environmentId,
  search,
  onSearch,
}: {
  readonly environmentId: EnvironmentId;
  readonly search: EnvironmentPageSearch;
  readonly onSearch: (search: EnvironmentPageSearch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const label = useEnvironmentLabel(environmentId);
  const machine = useEnvironmentMachine(environmentId);
  const availability = useEnvironmentAvailability(environmentId);
  const signInRequired = useEnvironment(environmentId)?.connection.signInRequired === true;
  const hasSnapshot = useEnvironmentShellHasSnapshot(environmentId);
  const state = useMultiplayer(environmentId);
  const isInvited = useIsInvited(environmentId);
  const me = state === null ? undefined : memberOf(state, state.people.me);
  const rows = useEnvironmentPageRows(environmentId);
  const query = search.q ?? "";
  const messageSearch = useThreadSearch([environmentId], query);
  const [settledOpen, setSettledOpen] = useState(false);
  const [settledCount, setSettledCount] = useState(SETTLED_STEP);

  const people = state?.people.members.filter((member) =>
    rows.some((row) => row.member?.id === member.id),
  );
  const person = people?.some(({ id }) => id === search.person) ? search.person : undefined;
  const ofPerson = person === undefined ? rows : rows.filter(({ member }) => member?.id === person);

  const shelf = useOlderSettledShelf({
    scopes: isInvited ? [] : [{ environmentId, projectIds: null }],
    expanded: settledOpen && query === "",
    visibleCount: settledCount,
  });
  const settled = ofPerson.filter(({ thread }) => isSettled(thread) && shelf.isListed(thread));
  const settledFailed = useOlderSettledShelfGrowth(
    shelf,
    settled.map(({ thread }) => thread),
  );
  const hasUnloaded =
    settledShelfFrontier([...shelf.environments.values()]) !== null &&
    shelf.unloadedCount(rows.map(({ thread }) => thread)) > 0;

  const words = foldSearchText(query).split(/\s+/).filter(Boolean);
  const matchedIds = new Set(messageSearch.matches.map(({ threadId }) => threadId));
  const found = ofPerson.filter(({ thread }) => {
    const title = foldSearchText(thread.title);
    return words.every((word) => title.includes(word)) || matchedIds.has(thread.id);
  });

  const active = ofPerson.filter(({ thread }) => !isSettled(thread));

  const content = (() => {
    if (availability === undefined) {
      return (
        <PageEmptyState
          icon={<UnplugIcon />}
          title={<T>This environment is not here</T>}
          description={<T>This app is not connected to it, or it is turned off.</T>}
        >
          <Button size="sm" render={<Link to="/settings/connections" />}>
            <T>Open Environments</T>
          </Button>
        </PageEmptyState>
      );
    }
    if (availability === "ended") {
      return (
        <PageEmptyState
          icon={<UnplugIcon />}
          title={m(ACCESS_ENDED)}
          description={<T>What was shared with you here is no longer open to you.</T>}
        />
      );
    }
    if (!hasSnapshot && signInRequired) {
      return (
        <PageEmptyState
          icon={<UnplugIcon />}
          title={signInToAgain(label ?? "", m)}
          description={<T>Its threads show here once this app has reached it.</T>}
        >
          <SignInAgainButton environmentId={environmentId} />
        </PageEmptyState>
      );
    }
    if (!hasSnapshot) {
      return availability === "offline" ? (
        <PageEmptyState
          icon={<UnplugIcon />}
          title={<T>Offline</T>}
          description={<T>Its threads show here once this app has reached it.</T>}
        />
      ) : (
        <div className="flex justify-center py-10">
          <Spinner aria-label={gt`Loading threads`} />
        </div>
      );
    }
    if (query !== "") {
      return found.length > 0 ? (
        <ThreadRows rows={found} />
      ) : (
        <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
          {messageSearch.isPending ? <T>Searching…</T> : <T>No threads match that.</T>}
        </p>
      );
    }
    if (rows.length === 0 && !hasUnloaded) {
      return (
        <PageEmptyState
          icon={<MessagesSquareIcon />}
          title={<T>No threads yet</T>}
          description={
            isInvited ? (
              <T>Nothing is shared with you here right now.</T>
            ) : (
              <T>What anyone starts in this environment shows here.</T>
            )
          }
        />
      );
    }
    return (
      <>
        {active.length > 0 ? (
          <ThreadRows rows={active} />
        ) : (
          <p className="px-3 py-4 text-sm text-muted-foreground">
            <T>Nothing is open here right now.</T>
          </p>
        )}
        {settled.length > 0 || hasUnloaded ? (
          <section aria-label={gt`Settled`}>
            <CollapsibleSectionHeader
              expanded={settledOpen}
              onClick={() => setSettledOpen(!settledOpen)}
            >
              <T context="section of settled threads">Settled</T>
            </CollapsibleSectionHeader>
            {settledOpen ? (
              <>
                <ThreadRows rows={settled.slice(0, settledCount)} />
                {settledFailed ? (
                  <Button size="xs" variant="ghost-muted" onClick={shelf.retry}>
                    <T>Could not load more. Retry</T>
                  </Button>
                ) : shelf.loading ? (
                  <div className="flex justify-center py-3">
                    <Spinner aria-label={gt`Loading threads`} />
                  </div>
                ) : settled.length > settledCount || hasUnloaded ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => setSettledCount(settledCount + SETTLED_STEP)}
                  >
                    <T>Show more</T>
                  </Button>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}
      </>
    );
  })();

  return (
    <SidebarInset
      {...workspaceAreaProps("environment", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="@container/pr-list flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt`Environment breadcrumb`}>
            <WorkspaceBreadcrumbItem current className="gap-2">
              <EnvironmentMachineIcon
                aria-hidden
                kind={machine}
                className="size-4 shrink-0 text-muted-foreground"
              />
              <h1 dir="auto" className="truncate">
                {label ?? <T>Environment</T>}
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {availability === undefined ? null : <EnvironmentStatus availability={availability} />}
          {availability === undefined ? null : (
            <div className="ms-auto flex items-center gap-2">
              <SharedTooltipTrigger
                label={gt`Copy link`}
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Copy link`}
                    onClick={() => void copyEnvironmentLink(environmentId)}
                  >
                    <LinkIcon aria-hidden />
                  </Button>
                }
              />
              {availability === "online" && hasSnapshot && !isInvited ? (
                <>
                  {state === null ? null : (
                    <Button
                      size="xs"
                      variant="outline"
                      aria-haspopup="dialog"
                      onClick={() => shareCommonsDialog.open(environmentId)}
                    >
                      <UserPlusIcon aria-hidden />
                      {gt({ context: "verb, lets people into a commons" })`Share`}
                    </Button>
                  )}
                  <NewThreadHereButton environmentId={environmentId} />
                </>
              ) : null}
            </div>
          )}
        </WorkspacePageHeader>
        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded" className="min-h-full gap-4">
            {availability === undefined || !hasSnapshot || isInvited ? null : (
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <PullRequestSearchInput
                    value={query}
                    label={gt`Search threads`}
                    placeholder={gt`Search threads`}
                    busy={query !== "" && messageSearch.isPending}
                    onChange={(q) => onSearch({ ...search, q })}
                    onSubmit={(q) => onSearch({ ...search, q })}
                  />
                </div>
                {people === undefined || people.length === 0 ? null : (
                  <PullRequestCompactFilterMenu
                    label={gt`Filter by person`}
                    outlined
                    value={person ?? EVERYONE}
                    options={[
                      { value: EVERYONE, label: gt`Everyone`, Icon: UsersIcon },
                      ...people.map(({ id, name }) => ({
                        value: id as string,
                        label:
                          id === state?.people.me
                            ? gt({ context: "marks yourself in a list of people" })`You`
                            : name,
                        Icon: UserIcon,
                      })),
                    ]}
                    onChange={(next) => onSearch({ ...search, person: next })}
                  />
                )}
              </div>
            )}
            {state === null ? null : (
              <>
                {state.people.purpose ? (
                  <p dir="auto" className="whitespace-pre-wrap text-sm">
                    {state.people.purpose}
                  </p>
                ) : null}
                <SharedEnvironmentNote />
                {me === undefined ? null : (
                  <MemberLinkSettings
                    environmentId={environmentId}
                    memberName={me.name}
                    offerOnly
                  />
                )}
              </>
            )}
            {hasSnapshot && (availability === "offline" || availability === "connecting") ? (
              <Alert variant="warning" size="compact">
                <UnplugIcon aria-hidden />
                <AlertDescription>
                  {signInRequired ? (
                    signInToAgain(label ?? "", m)
                  ) : availability === "offline" ? (
                    <T>
                      <Var>{label}</Var> is offline. This is the list from when it was last in sync.
                    </T>
                  ) : (
                    <T>
                      Reconnecting to <Var>{label}</Var>. This is the list from when it was last in
                      sync.
                    </T>
                  )}
                </AlertDescription>
                {signInRequired ? (
                  <AlertAction>
                    <SignInAgainButton environmentId={environmentId} />
                  </AlertAction>
                ) : null}
              </Alert>
            ) : null}
            {content}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}

/** Starts in the project of this environment that was worked in last. The composer can change it. */
function NewThreadHereButton({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const startNewThread = useNewThreadHandler();
  const canStart = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const threads = useVisibleThreadShells();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const project = pickHomeProject({
    projects,
    threads,
    connectedEnvironmentIds: [environmentId],
    primary: null,
  });
  if (!canStart) return null;
  return project === null ? (
    <Button size="xs" onClick={() => openCommandPalette({ open: "add-project" })}>
      <PlusIcon aria-hidden />
      <T>Add project</T>
    </Button>
  ) : (
    <Button
      size="xs"
      onClick={() => void startNewThread(scopeProjectRef(environmentId, project.id))}
    >
      <SquarePenIcon aria-hidden />
      {gt`New thread`}
    </Button>
  );
}

/** Threads that follow each other stand together, joined by a line at their start. */
function ThreadRows({ rows }: { readonly rows: ReadonlyArray<EnvironmentPageRow> }) {
  const gt = useGT();
  const groups: EnvironmentPageRow[][] = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last?.[0]?.groupId === row.groupId) last.push(row);
    else groups.push([row]);
  }
  return (
    <div className="flex flex-col divide-y divide-border">
      {groups.map((group) =>
        group.length === 1 ? (
          <EnvironmentThreadRow key={group[0]!.thread.id} row={group[0]!} />
        ) : (
          <div
            key={group[0]!.groupId}
            role="group"
            aria-label={gt`Threads that follow each other`}
            className="relative flex flex-col before:absolute before:inset-y-3 before:start-0 before:w-0.5 before:rounded-full before:bg-guest-foreground/40"
          >
            {group.map((row) => (
              <EnvironmentThreadRow key={row.thread.id} row={row} />
            ))}
          </div>
        ),
      )}
    </div>
  );
}
