import { useAtomValue } from "@effect/atom-react";
import { Dialog, DialogPanel, DialogPopup, DialogHeader, DialogTitle } from "../ui/dialog";
import {
  groupConnections,
  actingNeedsAcceptance,
  type FollowRow,
  followPause,
  startsWork,
} from "@t3tools/client-runtime/state/follows";
import { memberThreadOf } from "@t3tools/client-runtime/state/multiplayer";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadFollowBudget, ThreadFollowLimits } from "@t3tools/contracts/threadFollows";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronDownIcon,
  ArrowLeftIcon,
  CirclePauseIcon,
  EyeIcon,
  Link2Icon,
  SlidersHorizontalIcon,
  UnlinkIcon,
} from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { useThreadShell } from "~/state/entities";
import { useEnvironmentLabel } from "~/state/environments";
import { useMultiplayer, useOtherPersonsThread } from "~/state/multiplayer";
import {
  connectionsDialog,
  followThreadDialog,
  useFollowCommands,
  useFollowBudget,
  useFollowsAct,
  useThreadFollows,
} from "~/state/threadFollows";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { MemberAvatar } from "../multiplayer/MemberAvatar";
import { commitNumberFieldOnEnter } from "../settings/commitNumberFieldOnEnter";
import { Button } from "../ui/button";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { ConnectionGraph } from "./ConnectionGraph";
import { AcceptFollowDialog } from "./AcceptFollowDialog";

export function ConnectionsDialogHost() {
  const request = useAtomValue(connectionsDialog.atom);
  if (!request) return null;
  return (
    <FollowControls
      key={request.id}
      threadRef={request.threadRef}
      closeDialog={() => connectionsDialog.close(request)}
    />
  );
}

/** Whose thread this is, what it follows and what follows it. */
export function FollowControls({
  threadRef,
  closeDialog,
}: {
  readonly threadRef: ScopedThreadRef;
  closeDialog?: () => void;
}) {
  const gt = useGT();
  const rows = useThreadFollows(threadRef);
  const otherPerson = useOtherPersonsThread(threadRef);
  const environment = useEnvironmentLabel(threadRef.environmentId);
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [open, setOpen] = useState(Boolean(closeDialog));
  const close = closeDialog ?? (() => setOpen(false));
  const [review, setReview] = useState<FollowRow | null>(null);
  const follows = rows?.follows ?? [];
  const followedBy = rows?.followedBy ?? [];
  const count = new Set(
    [...follows, ...followedBy].map(({ other }) => `${other.environmentId} ${other.threadId}`),
  ).size;
  const isMine = otherPerson === null;
  const isWaiting = isMine && follows.some(({ follow }) => follow.status === "waiting");
  const spendsBudget = isMine && follows.some(({ follow }) => startsWork(follow));
  const view = useFollowBudget(spendsBudget ? threadRef : null, open);
  const pause = followPause(view, nowMs);
  // What needs its person opens the list by itself.
  const showsDetails = expanded ?? (isWaiting || pause !== undefined);
  if (!closeDialog && otherPerson === null && count === 0) return null;
  const groups = groupConnections({ follows, followedBy });
  const list = (label: string, listed: ReadonlyArray<FollowRow>, isSource: boolean) =>
    listed.length === 0 ? null : (
      <section aria-label={label} className="flex flex-col">
        <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{label}</h3>
        <ul>
          {listed.map((row) => (
            <FollowListRow
              key={`${row.other.environmentId} ${row.other.threadId}`}
              row={row}
              here={threadRef.environmentId}
              isSource={isSource}
              onOpen={close}
              onReview={(act) => {
                setOpen(false);
                setReview({ ...row, follow: { ...row.follow, act } });
              }}
            />
          ))}
        </ul>
      </section>
    );
  const content = (
    <div className="flex flex-col gap-2">
      {otherPerson === null ? null : (
        <p className="flex items-center gap-2 px-2 py-1 text-sm">
          <MemberAvatar member={otherPerson} />
          <span className="min-w-0 truncate">{gt`${{ name: otherPerson.name }}'s thread`}</span>
          {otherPerson.removed ? (
            <span className="text-xs text-muted-foreground">
              <T>Removed</T>
            </span>
          ) : null}
        </p>
      )}
      {rows === null ? null : (
        <>
          {list(gt`Joined`, groups.joined, true)}
          {list(
            gt({ context: "heading above the threads this thread follows" })`Follows`,
            groups.follows,
            true,
          )}
          {view.budget !== null ? (
            <FollowBudget threadRef={threadRef} budget={view.budget} nowMs={nowMs} />
          ) : null}
          {list(
            gt({ context: "heading above the threads that follow this one" })`Followed by`,
            groups.followedBy,
            false,
          )}
          <Button
            size="sm"
            variant="ghost-muted"
            onClick={() => {
              close();
              followThreadDialog.open(threadRef);
            }}
          >
            <T>Follow a thread…</T>
          </Button>
        </>
      )}
    </div>
  );
  if (closeDialog) {
    if (review) return <ReviewFollow row={review} onClose={closeDialog} />;
    return (
      <Dialog
        open
        onOpenChange={(value) => {
          if (!value) closeDialog();
        }}
      >
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              <T>Connections</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {count > 0 ? (
              <>
                <ConnectionGraph threadRef={threadRef} groups={groups} close={closeDialog} />
                <Button
                  variant="ghost-muted"
                  size="sm"
                  aria-expanded={showsDetails}
                  onClick={() => setExpanded(!showsDetails)}
                >
                  <ChevronDownIcon
                    aria-hidden
                    className={showsDetails ? "rotate-180" : undefined}
                  />
                  <T>Details</T> <span className="tabular-nums">{count}</span>
                </Button>
              </>
            ) : null}
            {showsDetails || !count ? content : null}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-1">
      {otherPerson === null ? null : (
        <Button
          size="xs"
          variant="ghost-muted"
          render={
            <Link
              to="/environments/$environmentId"
              params={{ environmentId: threadRef.environmentId }}
            />
          }
          aria-label={gt`Back to all threads`}
        >
          <ArrowLeftIcon aria-hidden />
          <span className="max-w-32 truncate max-md:sr-only">{environment ?? gt`All threads`}</span>
        </Button>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={
                otherPerson !== null
                  ? gt`${{ name: otherPerson.name }}'s thread`
                  : isWaiting
                    ? gt`Followed threads, one waits for you to accept it`
                    : pause !== undefined
                      ? gt`Followed threads, paused by the budget`
                      : gt`Followed threads`
              }
            />
          }
        >
          {otherPerson === null ? null : <MemberAvatar member={otherPerson} />}
          {count === 0 ? null : (
            <>
              {isWaiting ? (
                <EyeIcon aria-hidden className="text-warning-foreground" />
              ) : pause !== undefined ? (
                <CirclePauseIcon aria-hidden />
              ) : (
                <Link2Icon aria-hidden />
              )}
              <span className="tabular-nums">{count}</span>
              {isWaiting ? (
                <span className="text-warning-foreground max-md:sr-only">
                  {gt({ context: "verb, look at a follow before accepting it" })`Review`}
                </span>
              ) : null}
            </>
          )}
        </PopoverTrigger>
        <PopoverPopup align="end" width="md" padding="compact">
          {content}
        </PopoverPopup>
      </Popover>
      {review === null ? null : <ReviewFollow row={review} onClose={() => setReview(null)} />}
    </div>
  );
}

/** Asks for what `row.follow.act` says, which the follow itself may not do yet. */
function ReviewFollow({
  row: { environmentId, environment, follow, other, title },
  onClose,
}: {
  readonly row: FollowRow;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const commands = useFollowCommands(environmentId);
  const label = useEnvironmentLabel(other.environmentId);
  const { threadId, sourceThreadId } = follow;
  return (
    <AcceptFollowDialog
      source={label ?? environment ?? gt`another environment`}
      follower={environmentId}
      title={useThreadShell(other)?.title || title || gt`Untitled thread`}
      act={follow.act}
      isFollowing={follow.status !== "waiting"}
      onAccept={() =>
        commands.set({
          threadId,
          sourceThreadId,
          sourceEnvironmentId: other.environmentId,
          following: true,
          act: follow.act,
          accept: true,
        })
      }
      onClose={onClose}
    />
  );
}

function FollowListRow({
  row: { environment, environmentId, follow, other, title: heard },
  here,
  isSource,
  onOpen,
  onReview,
}: {
  readonly row: FollowRow;
  readonly here: ScopedThreadRef["environmentId"];
  /** The row is a thread that is followed; otherwise it is one that follows. */
  readonly isSource: boolean;
  readonly onOpen: () => void;
  readonly onReview: (act: boolean) => void;
}) {
  const gt = useGT();
  const shell = useThreadShell(other);
  const title = shell?.title || heard || gt`Untitled thread`;
  const otherPerson = useOtherPersonsThread(other);
  const label = useEnvironmentLabel(other.environmentId) ?? environment;
  const state = useMultiplayer(environmentId);
  const commands = useFollowCommands(environmentId);
  const [busy, setBusy] = useState(false);
  // Its person decides what a thread follows.
  const canChange =
    state === null || memberThreadOf(state, follow.threadId).memberId === state.people.me;
  const { threadId, sourceThreadId, sourceEnvironmentId, status } = follow;
  const change = async (following: boolean, act?: boolean) => {
    setBusy(true);
    await commands.set({
      threadId,
      sourceThreadId,
      ...(sourceEnvironmentId === undefined ? {} : { sourceEnvironmentId }),
      following,
      ...(act === undefined ? {} : { act }),
    });
    setBusy(false);
  };
  const details = [
    !isSource || status === "active"
      ? undefined
      : status === "waiting"
        ? gt`Waits for you to accept it`
        : status === "unreachable"
          ? gt`Can’t be reached, trying again`
          : status === "deleted"
            ? gt({ context: "status of a thread that is followed" })`No longer available`
            : gt`The link to it ended`,
    otherPerson?.name,
    other.environmentId === here ? undefined : label,
  ].filter(Boolean);
  const content = (
    <>
      {otherPerson === null ? null : <MemberAvatar member={otherPerson} />}
      <span className="flex min-w-0 flex-col items-start">
        <span dir={textDirection(title)} className="max-w-full truncate">
          {title}
        </span>
        {details.length === 0 ? null : (
          <span className="max-w-full truncate text-xs font-normal text-muted-foreground">
            {details.join(" · ")}
          </span>
        )}
      </span>
    </>
  );
  return (
    <li className="flex items-center gap-1" data-follow-status={status}>
      {shell === null ? (
        <span className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-sm">{content}</span>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className="h-auto min-w-0 flex-1 justify-start py-1"
          render={
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams(other)}
              onClick={onOpen}
            />
          }
        >
          {content}
        </Button>
      )}
      {!canChange || !isSource ? null : status === "waiting" ? (
        <Button size="xs" variant="outline" onClick={() => onReview(follow.act)}>
          {gt({ context: "verb, look at a follow before accepting it" })`Review`}
        </Button>
      ) : (
        <ActSwitch
          environmentId={environmentId}
          title={title}
          act={follow.act}
          disabled={busy}
          onChange={(act) => {
            if (act && actingNeedsAcceptance(follow)) onReview(act);
            else void change(true, act);
          }}
        />
      )}
      {canChange ? (
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={busy}
              aria-label={gt`Unfollow ${{ title }}`}
              onClick={() => void change(false)}
            />
          }
          label={<T>Unfollow</T>}
        >
          <UnlinkIcon aria-hidden />
        </SharedTooltipTrigger>
      ) : null}
    </li>
  );
}

function ActSwitch({
  environmentId,
  title,
  act,
  disabled,
  onChange,
}: {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly title: string;
  readonly act: boolean;
  readonly disabled: boolean;
  readonly onChange: (act: boolean) => void;
}) {
  const gt = useGT();
  // An earlier server's follows only tell.
  if (!useFollowsAct(environmentId)) return null;
  return (
    <SharedTooltipTrigger
      render={
        <Switch
          size="sm"
          checked={act}
          disabled={disabled}
          aria-label={gt`Start work on news from ${{ title }}`}
          onCheckedChange={onChange}
        />
      }
      label={<T>Start work on news</T>}
    />
  );
}

/** What news may start by itself, how much of it is used, and what to change. */
function FollowBudget({
  threadRef,
  budget,
  nowMs,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly budget: ThreadFollowBudget;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const commands = useFollowCommands(threadRef.environmentId);
  const [editing, setEditing] = useState(false);
  const { limits, usedTokens, usedTurns } = budget;
  const pause = followPause(budget, nowMs);
  const change = (next: Partial<ThreadFollowLimits>) =>
    void commands.setLimits(threadRef.threadId, { ...limits, ...next });
  const field = (label: string, value: number, max: number, commit: (value: number) => void) => (
    <label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      {label}
      <NumberField
        key={value}
        size="sm"
        className="w-24"
        min={0}
        max={max}
        defaultValue={value}
        onValueCommitted={(next) => {
          if (next !== null && next !== value) commit(Math.round(next));
        }}
      >
        <NumberFieldGroup>
          <NumberFieldInput aria-label={label} onKeyDown={commitNumberFieldOnEnter} />
        </NumberFieldGroup>
      </NumberField>
    </label>
  );
  return (
    <section className="flex flex-col gap-2 px-2 text-xs">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1 text-muted-foreground tabular-nums">
          <h3 className="font-medium">
            <T>Started by news in 24 hours</T>
          </h3>
          <p>
            {gt`${{ usedTurns }} of ${{ turns: limits.turns }} turns, ${{ usedTokens: formatTokens(usedTokens) }} of ${{ tokens: formatTokens(limits.tokens) }} tokens`}
          </p>
        </div>
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-expanded={editing}
              aria-label={gt`Change the budget`}
              onClick={() => setEditing(!editing)}
            />
          }
          label={<T>Change the budget</T>}
        >
          <SlidersHorizontalIcon aria-hidden />
        </SharedTooltipTrigger>
      </div>
      {pause === undefined ? null : (
        <p role="status">
          {pause.until === null ? (
            <T>The budget starts no work by itself. News waits for your next message.</T>
          ) : (
            <T>
              The budget is used up until{" "}
              <Var>
                {formatUpcomingTimestamp(pause.until, timestampFormat, nowMs, undefined, m)}
              </Var>
              . News waits until then, or for your next message.
            </T>
          )}
        </p>
      )}
      {editing ? (
        <>
          {field(gt({ context: "count of agent turns" })`Turns`, limits.turns, 1_000, (turns) =>
            change({ turns }),
          )}
          {field(gt`Tokens of news`, limits.tokens, 10_000_000, (tokens) => change({ tokens }))}
          {field(gt`Quiet seconds before a turn`, limits.quietSeconds, 86_400, (quietSeconds) =>
            change({ quietSeconds }),
          )}
        </>
      ) : null}
    </section>
  );
}
