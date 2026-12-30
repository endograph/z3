import { useAtomValue } from "@effect/atom-react";
import {
  actingNeedsAcceptance,
  followNeedsAcceptance,
  followPause,
  type FollowDirection,
  type FollowRow,
} from "@t3tools/client-runtime/state/follows";
import { memberThreadOf, otherMemberOf } from "@t3tools/client-runtime/state/multiplayer";
import {
  runAtomCommand,
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  filterSearchableThreads,
  threadTitleMatchesQuery,
} from "@t3tools/client-runtime/state/thread-search";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ThreadFollowLimits,
  type ThreadFollowBudget,
  type ThreadFollowSetInput,
} from "@t3tools/contracts/threadFollows";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { followReach, followMachines } from "../../state/threadFollows.ts";
import { follows } from "../../state/threadSharing.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { environmentThreadShells, environmentProjects } from "../../state/threads.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { invitations } from "../../state/multiplayer.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Button } from "../../ui/Button.tsx";
import { alert, showAlert } from "../../ui/uikit.ts";
import { FieldRow, Note, SettingsPage } from "../settings/controls.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";

const validLimits = Schema.is(ThreadFollowLimits);

function Budget({
  current,
  budget,
  close,
}: {
  current: ScopedThreadRef;
  budget: ThreadFollowBudget;
  close: () => void;
}) {
  const m = useMessages();
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState({
    turns: String(budget.limits.turns),
    tokens: String(budget.limits.tokens),
    quietSeconds: String(budget.limits.quietSeconds),
  });
  const limits = {
    turns: Number(draft.turns),
    tokens: Number(draft.tokens),
    quietSeconds: Number(draft.quietSeconds),
  };
  const valid = Object.values(draft).every((value) => /^\d+$/.test(value)) && validLimits(limits);
  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      follows.setLimits,
      { environmentId: current.environmentId, input: { threadId: current.threadId, limits } },
      { reportFailure: false },
    );
    setSaving(false);
    if (result._tag === "Success") close();
    else if (!isAtomCommandInterrupted(result))
      alert(m(msg("Could not change the budget")), atomCommandFailureMessage(result, m));
  };
  const field = (key: keyof ThreadFollowLimits, label: string) => (
    <FieldRow
      label={label}
      defaultValue={draft[key]}
      onChange={(value) => setDraft({ ...draft, [key]: value })}
      verbatim
      disabled={saving}
    />
  );
  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Started by news in 24 hours"))}>
        {field("turns", m(msg({ context: "count of agent turns" })`Turns`))}
        {field("tokens", m(msg("Tokens of news")))}
        {field("quietSeconds", m(msg("Quiet seconds before a turn")))}
      </GroupedSection>
      <Note>
        {m(
          msg(
            "Set turns or tokens to zero to pause automatic work. Updates still reach your agent on your next message.",
          ),
        )}
      </Note>
      {!valid ? <Note>{m(msg("Enter whole numbers within the limits shown."))}</Note> : null}
      <Button label={m(msg("Save"))} onPress={() => void save()} disabled={saving || !valid} />
      <Button label={m(msg("Cancel"))} tone="secondary" onPress={close} disabled={saving} />
    </SettingsPage>
  );
}

export function ThreadFollowsScreen() {
  const current = useRoute().params as ScopedThreadRef;
  const m = useMessages();
  const [page, setPage] = useState<FollowDirection | "budget" | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = useAtomValue(followReach.rowsAtom(current));
  const machines = useAtomValue(followMachines);
  const invited = useAtomValue(invitations.environmentsAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const sources = useAtomValue(followReach.environmentsAtom(current, "follows"));
  const receivers = useAtomValue(followReach.environmentsAtom(current, "followed"));
  const canEdit = (id: EnvironmentId, threadId: ThreadId) => {
    const machine = machines.get(id);
    return (
      machine?.writable &&
      !invited.has(id) &&
      (!machine.state ||
        memberThreadOf(machine.state, threadId).memberId === machine.state.people.me)
    );
  };
  const mine = canEdit(current.environmentId, current.threadId);
  const canBudget = useAtomValue(follows.setLimits.permissionAtom(current.environmentId));
  const { budget } = useAtomValue(
    follows.budgetAtom(mine && rows?.follows.length ? current : null, "details"),
  );
  const pause = followPause(budget ?? null, useNowMinuteMs());
  const label = (id: EnvironmentId) => presentations.get(id)?.entry.target.label;
  const back = () => {
    setQuery("");
    setPage(null);
  };
  const change = async (
    environmentId: EnvironmentId,
    input: ThreadFollowSetInput,
    review: boolean,
    sourceLabel?: string,
  ) => {
    if (busy || !canEdit(environmentId, input.threadId)) return;
    setBusy(true);
    try {
      if (review) {
        const source =
          (input.sourceEnvironmentId && label(input.sourceEnvironmentId)) ??
          sourceLabel ??
          m(msg("another environment"));
        const machine = label(environmentId) ?? m(msg("this environment"));
        const choice = await showAlert(
          input.act ? m(msg("Start work on news")) : m(msg("Follow a thread")),
          input.act
            ? m(
                msg`Other people can write in ${{ source }}. Their messages can start work automatically and could trick your agent into misusing its access to ${{ machine }}. Only allow this if you trust everyone there.`,
              )
            : m(
                msg`Other people can write in ${{ source }}. Your agent will read their messages on its next turn and could be tricked into misusing its access to ${{ machine }}. Only follow if you trust everyone there.`,
              ),
          [
            { title: m(msg("Cancel")), style: "cancel" },
            {
              title: input.act
                ? m(msg("Turn on"))
                : m(msg({ context: "verb, follow a thread" })`Follow`),
            },
          ],
        );
        if (choice !== 1) return;
      }
      const result = await runAtomCommand(
        appAtomRegistry,
        follows.set,
        { environmentId, input: review ? { ...input, accept: true } : input },
        { reportFailure: false },
      );
      if (result._tag === "Success") back();
      else if (!isAtomCommandInterrupted(result))
        alert(
          m(
            input.following
              ? msg("Could not follow the thread")
              : msg("Could not unfollow the thread"),
          ),
          atomCommandFailureMessage(result, m),
        );
    } finally {
      setBusy(false);
    }
  };
  const group = (outgoing: boolean, items: readonly FollowRow[], add: boolean) =>
    items.length || add ? (
      <GroupedSection
        title={m(
          outgoing
            ? msg({ context: "heading above the threads this thread follows" })`Follows`
            : msg({ context: "heading above the threads that follow this one" })`Followed by`,
        )}
      >
        {items.map(({ environmentId, follow, other, title, environment }) => {
          const { threadId, sourceThreadId, sourceEnvironmentId, status } = follow;
          const target = {
            threadId,
            sourceThreadId,
            ...(sourceEnvironmentId ? { sourceEnvironmentId } : {}),
          };
          const name =
            shells.find((t) => t.environmentId === other.environmentId && t.id === other.threadId)
              ?.title ||
            title ||
            m(msg("Untitled thread"));
          const editable = canEdit(environmentId, threadId);
          const waiting = status === "waiting";
          const problem = waiting
            ? m(msg("Waits for you to accept it"))
            : status === "unreachable"
              ? m(msg("Can’t be reached, trying again"))
              : status === "deleted"
                ? m(msg({ context: "status of a thread that is followed" })`No longer available`)
                : status === "unlinked"
                  ? m(msg("The link to it ended"))
                  : null;
          return (
            <View key={JSON.stringify(other)}>
              <GroupedRow
                title={name}
                subtitle={[label(other.environmentId) ?? environment, outgoing && problem]
                  .filter(Boolean)
                  .join(" · ")}
                {...(editable
                  ? {
                      disabled: busy,
                      detail: m(msg`Unfollow ${{ title: name }}`),
                      onPress: () =>
                        void change(environmentId, { ...target, following: false }, false),
                    }
                  : {})}
              />
              {editable && outgoing && machines.get(environmentId)?.acts ? (
                <GroupedRow
                  disabled={busy}
                  title={m(msg("Start work on news"))}
                  detail={
                    waiting
                      ? m(msg({ context: "verb, look at a follow before accepting it" })`Review`)
                      : m(follow.act ? msg("On") : msg("Off"))
                  }
                  onPress={() =>
                    void change(
                      environmentId,
                      { ...target, following: true, act: waiting ? follow.act : !follow.act },
                      waiting || actingNeedsAcceptance(follow),
                      environment,
                    )
                  }
                />
              ) : null}
            </View>
          );
        })}
        {add ? (
          <GroupedRow
            icon="plus"
            disabled={busy}
            title={m(outgoing ? msg("Follow a thread…") : msg("Follow from another thread…"))}
            onPress={() => setPage(outgoing ? "follows" : "followed")}
          />
        ) : null}
      </GroupedSection>
    ) : null;
  const outgoing = page === "follows";
  const pick = (other: ScopedThreadRef) => {
    const [follower, source] = outgoing ? [current, other] : [other, current];
    const linked = follower.environmentId !== source.environmentId;
    void change(
      follower.environmentId,
      {
        threadId: follower.threadId,
        sourceThreadId: source.threadId,
        ...(linked ? { sourceEnvironmentId: source.environmentId } : {}),
        following: true,
      },
      linked &&
        followNeedsAcceptance(
          machines.get(source.environmentId)?.state ?? null,
          machines.get(follower.environmentId)?.state ?? null,
          invited.has(source.environmentId),
        ),
    );
  };
  const existing = outgoing ? rows?.follows : rows?.followedBy;
  const choices =
    page === "follows" || page === "followed"
      ? filterSearchableThreads(shells).filter(
          ({ environmentId, id, title }) =>
            (outgoing ? sources : receivers).includes(environmentId) &&
            (outgoing ? mine : canEdit(environmentId, id)) &&
            !(current.environmentId === environmentId && current.threadId === id) &&
            !existing?.some(
              ({ other }) => other.environmentId === environmentId && other.threadId === id,
            ) &&
            threadTitleMatchesQuery(title, query),
        )
      : null;
  const canReceive = receivers.some((id) => machines.get(id)?.writable && !invited.has(id));
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar title={{ text: m(msg("Followed threads")) }} />
      {page === "budget" && canBudget && budget ? (
        <Budget current={current} budget={budget} close={back} />
      ) : choices ? (
        <SettingsPage lazy>
          <Button label={m(msg("Cancel"))} onPress={back} disabled={busy} tone="secondary" />
          <Note>
            {m(
              outgoing
                ? msg(
                    "This thread’s agent reads what is asked and answered in the thread you pick, the next time it works.",
                  )
                : msg(
                    "The agent of the thread you pick reads what is asked and answered here, the next time it works.",
                  ),
            )}
          </Note>
          <FieldRow defaultValue="" placeholder={m(msg("Search threads"))} onChange={setQuery} />
          {choices.map((t) => (
            <GroupedRow
              key={JSON.stringify([t.environmentId, t.id])}
              title={t.title || m(msg("Untitled thread"))}
              subtitle={[
                otherMemberOf(machines.get(t.environmentId)?.state ?? null, t.id)?.name,
                projects.find((p) => p.environmentId === t.environmentId && p.id === t.projectId)
                  ?.title,
                label(t.environmentId),
              ]
                .filter(Boolean)
                .join(" · ")}
              disabled={busy}
              icon="plus"
              onPress={() => pick({ environmentId: t.environmentId, threadId: t.id })}
            />
          ))}
        </SettingsPage>
      ) : (
        <SettingsPage>
          {!rows ? (
            <Note>{m(msg("Loading…"))}</Note>
          ) : (
            <>
              {!mine && !canReceive && !rows.follows.length && !rows.followedBy.length ? (
                <Note>{m(msg("No followed threads"))}</Note>
              ) : null}
              {group(true, rows.follows, !!mine && sources.includes(current.environmentId))}
              {budget && canBudget ? (
                <GroupedSection title={m(msg("Started by news in 24 hours"))}>
                  <GroupedRow
                    title={m(msg("Change the budget"))}
                    subtitle={m(
                      msg`${{ usedTurns: budget.usedTurns }} of ${{ turns: budget.limits.turns }} turns, ${{ usedTokens: budget.usedTokens }} of ${{ tokens: budget.limits.tokens }} tokens`,
                    )}
                    onPress={() => setPage("budget")}
                  />
                </GroupedSection>
              ) : null}
              {pause ? (
                <Note>
                  {pause.until === null
                    ? m(
                        msg(
                          "The budget starts no work by itself. News waits for your next message.",
                        ),
                      )
                    : new Date(pause.until).toLocaleString()}
                </Note>
              ) : null}
              {group(false, rows.followedBy, canReceive)}
            </>
          )}
        </SettingsPage>
      )}
    </View>
  );
}
