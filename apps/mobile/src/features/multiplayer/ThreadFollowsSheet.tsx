import { commonsThreadScope } from "@t3tools/client-runtime/member-join";
import { LegendList } from "@legendapp/list/react-native";
import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import {
  groupConnections,
  actingNeedsAcceptance,
  followNeedsAcceptance,
  followPause,
  type FollowDirection,
  type FollowRow,
} from "@t3tools/client-runtime/state/follows";
import { memberThreadOf, otherMemberOf } from "@t3tools/client-runtime/state/multiplayer";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  filterSearchableThreads,
  threadTitleMatchesQuery,
} from "@t3tools/client-runtime/state/thread-search";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ThreadFollowLimits,
  type ThreadFollowBudget,
  type ThreadFollowSetInput,
} from "@t3tools/contracts/threadFollows";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { ConnectionGraph } from "./ConnectionGraph";
import { useReturnToThread } from "../threads/thread-inspector-navigation";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { IconButton } from "../../components/ui/IconButton";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useNowMinuteMs } from "../../lib/clock";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useDestinationThreadShells, useProjects, useQuietThreadShell } from "../../state/entities";
import { readIsInvited } from "../../state/invitations";
import { environmentIdentitiesAtom } from "../../state/presentation";
import { followReach, writableFollowersAtom } from "../../state/threadFollows";
import { multiplayerEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  sharedEnvironmentsAtom,
  useIsSomeoneElses,
  useMultiplayer,
  useMyThreads,
  useOtherPersonsThread,
} from "./useMultiplayer";

const { follows } = multiplayerEnvironment;

function useChangeFollow(sourceLabel?: string) {
  const gt = useGT();
  const m = useMessages();
  const set = useAtomCommand(follows.set, { reportFailure: false });
  const identities = useAtomValue(environmentIdentitiesAtom);
  const [busy, setBusy] = useState(false);
  const change = (
    environmentId: EnvironmentId,
    input: ThreadFollowSetInput,
    review: boolean,
    done?: () => void,
  ) => {
    const submit = async () => {
      setBusy(true);
      const result = await set({
        environmentId,
        input: review ? { ...input, accept: true } : input,
      });
      setBusy(false);
      if (result._tag === "Success") done?.();
      else if (!isAtomCommandInterrupted(result)) {
        Dialog.alert(
          input.following ? gt`Could not follow the thread` : gt`Could not unfollow the thread`,
          atomCommandFailureMessage(result, m),
        );
      }
    };
    if (!review) return void submit();
    const source =
      identities.find((entry) => entry.environmentId === input.sourceEnvironmentId)?.label ??
      sourceLabel ??
      gt`another environment`;
    const machine =
      identities.find((entry) => entry.environmentId === environmentId)?.label ??
      gt`this environment`;
    void Dialog.confirm({
      title: input.act ? gt`Start work on news` : gt`Follow a thread`,
      message: input.act
        ? gt`Other people can write in ${{ source }}. Their messages can start work automatically and could trick your agent into misusing its access to ${{ machine }}. Only allow this if you trust everyone there.`
        : gt`Other people can write in ${{ source }}. Your agent will read their messages on its next turn and could be tricked into misusing its access to ${{ machine }}. Only follow if you trust everyone there.`,
      confirmText: input.act ? gt`Turn on` : gt({ context: "verb, follow a thread" })`Follow`,
      onConfirm: () => void submit(),
    });
  };
  return { busy, change, identities };
}

function Relationship({ row, outgoing }: { row: FollowRow; outgoing: boolean }) {
  const gt = useGT();
  const { environmentId, follow, other } = row;
  const { threadId, sourceThreadId, sourceEnvironmentId, status } = follow;
  const openThread = useReturnToThread();
  const shell = useQuietThreadShell(other);
  const title = shell?.title || row.title || gt`Untitled thread`;
  const { busy, change, identities } = useChangeFollow(row.environment);
  const label =
    identities.find((entry) => entry.environmentId === other.environmentId)?.label ??
    row.environment;
  const person = useOtherPersonsThread(other);
  const state = useMultiplayer(environmentId);
  const canEdit =
    useAtomValue(follows.set.permissionAtom(environmentId)) &&
    (state === null || memberThreadOf(state, threadId).memberId === state.people.me);
  const acts = useAtomValue(follows.graphAtom(environmentId))?.acts;
  const target = {
    threadId,
    sourceThreadId,
    ...(sourceEnvironmentId === undefined ? {} : { sourceEnvironmentId }),
  };
  const problem =
    status === "waiting"
      ? gt`Waits for you to accept it`
      : status === "unreachable"
        ? gt`Can’t be reached, trying again`
        : status === "deleted"
          ? gt({ context: "status of a thread that is followed" })`No longer available`
          : status === "unlinked"
            ? gt`The link to it ended`
            : undefined;
  const adjust = (act: boolean) =>
    change(
      environmentId,
      { ...target, following: true, act },
      status === "waiting" || (act && actingNeedsAcceptance(follow)),
    );
  return (
    <View className="px-4 py-2">
      <View className="flex-row items-center">
        <Pressable
          accessibilityRole="link"
          disabled={!shell}
          onPress={() => openThread(other)}
          className="flex-1 py-1 active:opacity-60"
        >
          <AppText className="font-t3-medium text-foreground">{title}</AppText>
          <AppText textRole="footnote" className="text-foreground-muted">
            {[person?.name, label, outgoing && problem].filter(Boolean).join(" · ")}
          </AppText>
        </Pressable>
        {canEdit ? (
          <IconButton
            icon="xmark.circle"
            accessibilityLabel={gt`Unfollow ${{ title }}`}
            disabled={busy}
            onPress={() => change(environmentId, { ...target, following: false }, false)}
          />
        ) : null}
      </View>
      {canEdit && outgoing && acts ? (
        status === "waiting" ? (
          <Button
            size="compact"
            label={gt({ context: "verb, look at a follow before accepting it" })`Review`}
            disabled={busy}
            onPress={() => adjust(follow.act)}
          />
        ) : (
          <View className="min-h-11 flex-row items-center justify-between gap-2">
            <AppText className="flex-1 text-sm text-foreground-secondary">
              <T>Start work on news</T>
            </AppText>
            <ThemedSwitch
              accessibilityLabel={gt`Start work on news from ${{ title }}`}
              value={follow.act}
              disabled={busy}
              onValueChange={adjust}
            />
          </View>
        )
      ) : null}
    </View>
  );
}

function PickThread({
  current,
  direction,
  existing,
  onClose,
}: {
  current: ScopedThreadRef;
  direction: FollowDirection;
  existing: readonly FollowRow[];
  onClose: () => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const { busy, change, identities } = useChangeFollow();
  const m = useMessages();
  const outgoing = direction === "follows";
  const places = useAtomValue(followReach.environmentsAtom(current, direction));
  const writable = useAtomValue(writableFollowersAtom);
  const shared = useAtomValue(sharedEnvironmentsAtom);
  const commonsLabel =
    outgoing && shared.has(current.environmentId)
      ? identities.find((entry) => entry.environmentId === current.environmentId)?.label
      : null;
  const projects = useProjects();
  const all = useDestinationThreadShells();
  const mine = useMyThreads(all);
  const linked = new Set(
    existing.map(({ other }) => scopedThreadKey(other.environmentId, other.threadId)),
  );
  linked.add(scopedThreadKey(current.environmentId, current.threadId));
  const choices = filterSearchableThreads(outgoing ? all : mine).filter(
    ({ environmentId, id, title }) =>
      places.includes(environmentId) &&
      writable.includes(outgoing ? current.environmentId : environmentId) &&
      !linked.has(scopedThreadKey(environmentId, id)) &&
      threadTitleMatchesQuery(title, search),
  );
  const pick = (other: ScopedThreadRef) => {
    const [follower, source] = outgoing ? [current, other] : [other, current];
    const linkedSource = follower.environmentId !== source.environmentId;
    change(
      follower.environmentId,
      {
        threadId: follower.threadId,
        sourceThreadId: source.threadId,
        ...(linkedSource ? { sourceEnvironmentId: source.environmentId } : {}),
        following: true,
      },
      linkedSource &&
        followNeedsAcceptance(
          shared.get(source.environmentId) ?? null,
          shared.get(follower.environmentId) ?? null,
          readIsInvited(source.environmentId),
        ),
      onClose,
    );
  };
  const projectNames = new Map(
    projects.map((project) => [scopedProjectKey(project.environmentId, project.id), project.title]),
  );
  return (
    <>
      <SheetHeader title={gt`Follow a thread`} onCancel={onClose} dismissDisabled={busy} />
      <ScreenContent>
        <LegendList
          renderScrollComponent={NativeScrollView}
          extraData={{ busy, shared, identities, projectNames, current, direction }}
          estimatedItemSize={72}
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 48 }}
          data={choices}
          keyExtractor={(item) => scopedThreadKey(item.environmentId, item.id)}
          ListHeaderComponent={
            <View className="gap-3 py-3">
              <AppText className="text-sm text-foreground-secondary">
                {outgoing ? (
                  <T>
                    This thread’s agent reads what is asked and answered in the thread you pick, the
                    next time it works.
                  </T>
                ) : (
                  <T>
                    The agent of the thread you pick reads what is asked and answered here, the next
                    time it works.
                  </T>
                )}
              </AppText>
              {commonsLabel ? (
                <AppText className="text-xs text-foreground-muted">
                  {m(commonsThreadScope(commonsLabel))}
                </AppText>
              ) : null}
              <AppTextInput
                accessibilityLabel={gt`Search threads`}
                placeholder={gt`Search threads`}
                value={search}
                onChangeText={setSearch}
                autoCapitalize="none"
                autoCorrect={false}
                className="min-h-12 rounded-xl bg-subtle px-4 text-base"
              />
            </View>
          }
          ListEmptyComponent={
            <AppText className="py-4 text-center text-foreground-muted">{gt`No matching threads`}</AppText>
          }
          renderItem={({ item }) => {
            const owner = otherMemberOf(shared.get(item.environmentId) ?? null, item.id);
            const environment = identities.find(
              (entry) => entry.environmentId === item.environmentId,
            )?.label;
            return (
              <ListActionRow
                icon="plus"
                label={item.title || gt`Untitled thread`}
                description={[
                  owner?.name,
                  projectNames.get(scopedProjectKey(item.environmentId, item.projectId)),
                  environment,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                disabled={busy}
                onPress={() => pick({ environmentId: item.environmentId, threadId: item.id })}
              />
            );
          }}
        />
      </ScreenContent>
    </>
  );
}

const validLimits = Schema.is(ThreadFollowLimits);

function BudgetEditor({
  current,
  budget,
  onClose,
}: {
  current: ScopedThreadRef;
  budget: ThreadFollowBudget;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const setLimits = useAtomCommand(follows.setLimits, { reportFailure: false });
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
    const result = await setLimits({
      environmentId: current.environmentId,
      input: { threadId: current.threadId, limits },
    });
    setSaving(false);
    if (result._tag === "Success") onClose();
    else if (!isAtomCommandInterrupted(result))
      Dialog.alert(gt`Could not change the budget`, atomCommandFailureMessage(result, m));
  };
  const field = (name: keyof ThreadFollowLimits, label: string, max: number) => (
    <View className="min-h-14 flex-row items-center gap-3 px-4">
      <View className="flex-1">
        <AppText className="text-foreground">{label}</AppText>
        {!/^\d+$/.test(draft[name]) || limits[name] > max ? (
          <AppText
            textRole="footnote"
            className="text-danger-foreground"
          >{`0–${max.toLocaleString()}`}</AppText>
        ) : null}
      </View>
      <AppTextInput
        accessibilityLabel={label}
        value={draft[name]}
        onChangeText={(value) => setDraft({ ...draft, [name]: value })}
        editable={!saving}
        selectTextOnFocus
        keyboardType="number-pad"
        placeholder={`0–${max}`}
        className="min-h-12 w-28 text-right text-base tabular-nums"
      />
    </View>
  );
  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      header={
        <SheetHeader
          title={gt`Change the budget`}
          onCancel={onClose}
          dismissDisabled={saving}
          confirm={{
            label: gt`Save`,
            onPress: () => void save(),
            loading: saving,
            disabled: !valid,
          }}
        />
      }
    >
      <ListSection
        separated
        title={gt`Started by news in 24 hours`}
        problem={valid ? undefined : gt`Enter whole numbers within the limits shown.`}
      >
        {field("turns", gt({ context: "count of agent turns" })`Turns`, 1000)}
        {field("tokens", gt`Tokens of news`, 10000000)}
        {field("quietSeconds", gt`Quiet seconds before a turn`, 86400)}
      </ListSection>
      <AppText className="text-sm text-foreground-muted">{gt`Set turns or tokens to zero to pause automatic work. Updates still reach your agent on your next message.`}</AppText>
    </FitSheet>
  );
}

export function ThreadFollowsSheet({ route }: StaticScreenProps<ScopedThreadRef>) {
  const current = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [page, setPage] = useState<FollowDirection | "budget" | null>(null);
  const rows = useAtomValue(followReach.rowsAtom(current));
  const title = useQuietThreadShell(current)?.title || gt`Untitled thread`;
  const mine = !useIsSomeoneElses(current);
  const canEdit = useAtomValue(follows.set.permissionAtom(current.environmentId));
  const canBudget = useAtomValue(follows.setLimits.permissionAtom(current.environmentId));
  const ownGraph = useAtomValue(follows.graphAtom(current.environmentId));
  const incoming = useAtomValue(followReach.environmentsAtom(current, "followed"));
  const writable = useAtomValue(writableFollowersAtom);
  const canReceive = incoming.some((id) => writable.includes(id));
  const now = useNowMinuteMs();
  const { budget } = useAtomValue(
    follows.budgetAtom(mine && rows?.follows.length ? current : null, "details"),
  );
  const pause = followPause(budget ?? null, now);
  const until = pause?.until;
  // What needs its person opens the list by itself.
  const showsDetails =
    expanded ??
    (until !== undefined ||
      (mine && Boolean(rows?.follows.some(({ follow }) => follow.status === "waiting"))));
  const back = () => setPage(null);
  if (page === "budget" && canBudget && budget)
    return <BudgetEditor current={current} budget={budget} onClose={back} />;
  if ((page === "follows" || page === "followed") && rows)
    return (
      <PickThread
        current={current}
        direction={page}
        existing={page === "follows" ? rows.follows : rows.followedBy}
        onClose={back}
      />
    );
  const groups = rows && groupConnections(rows);
  const count = groups
    ? groups.joined.length + groups.follows.length + groups.followedBy.length
    : 0;
  const group = (outgoing: boolean, items: readonly FollowRow[], add: boolean, joined = false) =>
    items.length || add ? (
      <ListSection
        separated
        title={
          joined
            ? gt`Joined`
            : outgoing
              ? gt({ context: "heading above the threads this thread follows" })`Follows`
              : gt({ context: "heading above the threads that follow this one" })`Followed by`
        }
      >
        {items.map((row) => (
          <Relationship
            key={scopedThreadKey(row.other.environmentId, row.other.threadId)}
            row={row}
            outgoing={outgoing}
          />
        ))}
        {add ? (
          <ListActionRow
            icon="plus"
            label={outgoing ? gt`Follow a thread…` : gt`Follow from another thread…`}
            onPress={() => setPage(outgoing ? "follows" : "followed")}
          />
        ) : null}
      </ListSection>
    ) : null;
  return (
    <FitSheet
      header={
        <SheetHeader title={gt`Connections`} subtitle={title} onClose={() => navigation.goBack()} />
      }
    >
      {!rows || !groups ? (
        <AppText>{gt`Loading…`}</AppText>
      ) : (
        <>
          {count ? (
            <>
              <ConnectionGraph threadRef={current} groups={groups} />
              <ListActionRow
                label={gt`Details`}
                icon={showsDetails ? "chevron.up" : "chevron.down"}
                onPress={() => setExpanded(!showsDetails)}
              />
            </>
          ) : null}
          {showsDetails || !count ? (
            <>
              {!canReceive &&
              rows.follows.length === 0 &&
              rows.followedBy.length === 0 &&
              !(mine && canEdit && ownGraph !== null) ? (
                <AppText className="text-foreground-muted">{gt`No followed threads`}</AppText>
              ) : null}
              {group(true, groups.joined, false, true)}
              {group(true, groups.follows, mine && canEdit && ownGraph !== null)}
              {budget && canBudget ? (
                <ListSection title={gt`Started by news in 24 hours`}>
                  <ListActionRow
                    label={gt`Change the budget`}
                    icon="slider.horizontal.3"
                    description={gt`${{ usedTurns: budget.usedTurns }} of ${{ turns: budget.limits.turns }} turns, ${{ usedTokens: budget.usedTokens }} of ${{ tokens: budget.limits.tokens }} tokens`}
                    onPress={() => setPage("budget")}
                  />
                </ListSection>
              ) : null}
              {until !== undefined ? (
                <AppText className="text-sm text-foreground-muted">
                  {until === null ? (
                    <T>The budget starts no work by itself. News waits for your next message.</T>
                  ) : (
                    <T>
                      The budget is used up until <Var>{new Date(until).toLocaleString()}</Var>.
                      News waits until then, or for your next message.
                    </T>
                  )}
                </AppText>
              ) : null}
              {group(false, groups.followedBy, canReceive)}
            </>
          ) : null}
        </>
      )}
    </FitSheet>
  );
}
