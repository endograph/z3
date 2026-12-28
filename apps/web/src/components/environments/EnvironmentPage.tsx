import type { EnvironmentConversation } from "@t3tools/client-runtime/state/conversations";
import { settledShelfFrontier } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { foldSearchText } from "@t3tools/shared/path";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { MessagesSquareIcon, UnplugIcon, UserIcon, UsersIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  useEnvironmentAvailability,
  useEnvironmentConversations,
} from "~/state/environmentConversations";
import { useEnvironmentLabel, useEnvironmentMachine } from "~/state/environments";
import { useMultiplayer } from "~/state/multiplayer";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "~/state/olderSettledShelf";
import { useThreadSearch } from "~/state/queries";
import { useEnvironmentShellHasSnapshot } from "~/state/shell";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { PageEmptyState } from "../PageEmptyState";
import { PullRequestCompactFilterMenu } from "../pullRequest/PullRequestCompactFilterMenu";
import { PullRequestSearchInput } from "../pullRequest/PullRequestListFilters";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Separator } from "../ui/separator";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ConversationRow } from "./ConversationRow";
import { EnvironmentStatus } from "./EnvironmentStatus";

export interface EnvironmentPageSearch {
  readonly q?: string;
  readonly person?: string;
}

const EVERYONE = "";
const SETTLED_STEP = 25;

/** Every conversation of one environment: those of a shared one that this person has not joined too. */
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
  const label = useEnvironmentLabel(environmentId);
  const machine = useEnvironmentMachine(environmentId);
  const availability = useEnvironmentAvailability(environmentId);
  const hasSnapshot = useEnvironmentShellHasSnapshot(environmentId);
  const state = useMultiplayer(environmentId);
  const conversations = useEnvironmentConversations(environmentId);
  const query = search.q ?? "";
  const messageSearch = useThreadSearch([environmentId], query);
  const [settledOpen, setSettledOpen] = useState(false);
  const [settledCount, setSettledCount] = useState(SETTLED_STEP);

  const people = state?.people.members.filter((member) =>
    conversations.some((conversation) => conversation.people.some(({ id }) => id === member.id)),
  );
  const person = people?.some(({ id }) => id === search.person) ? search.person : undefined;
  const ofPerson =
    person === undefined
      ? conversations
      : conversations.filter((conversation) => conversation.people.some(({ id }) => id === person));

  const shelf = useOlderSettledShelf({
    scopes: [{ environmentId, projectIds: null }],
    expanded: settledOpen && query === "",
    visibleCount: settledCount,
  });
  const settled = ofPerson.filter(
    (conversation) => conversation.settled && conversation.threads.some(shelf.isListed),
  );
  const settledFailed = useOlderSettledShelfGrowth(
    shelf,
    settled.map(({ thread }) => thread),
  );
  const heldThreads = conversations.flatMap(({ threads }) => threads);
  const hasUnloaded =
    settledShelfFrontier([...shelf.environments.values()]) !== null &&
    shelf.unloadedCount(heldThreads) > 0;

  const words = foldSearchText(query).split(/\s+/).filter(Boolean);
  const matchedIds = new Set(messageSearch.matches.map(({ threadId }) => threadId));
  const found = ofPerson.filter((conversation) => {
    const title = foldSearchText(conversation.thread.title);
    return words.every((word) => title.includes(word)) || matchedIds.has(conversation.threadId);
  });

  const list = (shown: ReadonlyArray<EnvironmentConversation>) => (
    <div className="flex flex-col">
      {shown.map((conversation, index) => (
        <Fragment key={conversation.threadId}>
          {index > 0 ? <Separator /> : null}
          <ConversationRow
            conversation={conversation}
            me={state?.people.me ?? null}
            reachable={availability === "online"}
          />
        </Fragment>
      ))}
    </div>
  );
  const active = ofPerson.filter((conversation) => !conversation.settled);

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
    if (!hasSnapshot) {
      return availability === "offline" ? (
        <PageEmptyState
          icon={<UnplugIcon />}
          title={<T>Offline</T>}
          description={<T>Its conversations show here once this app has reached it.</T>}
        />
      ) : (
        <div className="flex justify-center py-10">
          <Spinner aria-label={gt`Loading conversations`} />
        </div>
      );
    }
    if (query !== "") {
      return found.length > 0 ? (
        list(found)
      ) : (
        <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
          {messageSearch.isPending ? <T>Searching…</T> : <T>No conversations match that.</T>}
        </p>
      );
    }
    if (conversations.length === 0 && !hasUnloaded) {
      return (
        <PageEmptyState
          icon={<MessagesSquareIcon />}
          title={<T>No conversations yet</T>}
          description={<T>What anyone starts in this environment shows here.</T>}
        />
      );
    }
    return (
      <>
        {active.length > 0 ? (
          list(active)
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
                {list(settled.slice(0, settledCount))}
                {settledFailed ? (
                  <Button size="xs" variant="ghost-muted" onClick={shelf.retry}>
                    <T>Could not load more. Retry</T>
                  </Button>
                ) : shelf.loading ? (
                  <div className="flex justify-center py-3">
                    <Spinner aria-label={gt`Loading conversations`} />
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
        </WorkspacePageHeader>
        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded" className="min-h-full gap-4">
            {availability === undefined || !hasSnapshot ? null : (
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <PullRequestSearchInput
                    value={query}
                    label={gt`Search conversations`}
                    placeholder={gt`Search conversations`}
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
            {hasSnapshot && (availability === "offline" || availability === "connecting") ? (
              <Alert variant="warning" size="compact">
                <UnplugIcon aria-hidden />
                <AlertDescription>
                  {availability === "offline" ? (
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
              </Alert>
            ) : null}
            {content}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}
