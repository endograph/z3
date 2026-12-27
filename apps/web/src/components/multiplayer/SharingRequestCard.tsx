import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  linkRequestDisplay,
  linkRequestFailureMessage,
  type LinkRequestItem,
} from "@t3tools/client-runtime/link-request";
import { JOIN_PAGE } from "@t3tools/client-runtime/member-link";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type MultiplayerAction,
  type MultiplayerActionResult,
  MultiplayerError,
  OWNER_MEMBER_ID,
  type SharingRequest,
} from "@t3tools/contracts/multiplayer";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import type { PeerLinkRequestAnswerInput } from "@t3tools/contracts/peerLink";
import { setPairingTokenOnUrl } from "@t3tools/shared/remote";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, MinusIcon, UsersIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { connectPairing } from "~/connection/onboarding";
import {
  readEnvironment,
  readPrimaryEnvironmentId,
  useEnvironment,
  useEnvironmentLabel,
} from "~/state/environments";
import { reachableMachine, useLinkAsMember, useMemberLinkSource } from "~/state/memberLinks";
import { cardInvitationAtom, cardMachineAtom, useManagedEnvironments } from "~/state/multiplayer";
import { peerLinkEnvironment } from "~/state/peerLinks";
import { multiplayerEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "~/textDirection";
import { WorkLogRow } from "../chat/WorkLog";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { AccountReuseWarning, accountsUsedBefore, useAccountReuse } from "./AccountReuse";
import { InviteRow, LinkRow, useBusy } from "./InviteRows";
import { MemberLinkOption, useMemberLinkOption } from "./MemberLinkControls";
import { useMultiplayerAction } from "./useMultiplayerAction";

const INVITE_TTL_MINUTES = 24 * 60;
const NO_PEOPLE = Atom.make(null);

interface SharingCard {
  /** Where the agent asked, and where the answer goes. */
  readonly environmentId: EnvironmentId;
  readonly item: LinkRequestItem;
  readonly sharing: SharingRequest;
}

const isCardError = Schema.is(MultiplayerError);
const cardError = (detail: string) => new MultiplayerError({ detail });

/**
 * Where other people open an environment this app is connected to. Never what the agent wrote:
 * whoever answers at the link's address gets the invitation.
 */
const addressOf = (environmentId: EnvironmentId) =>
  environmentId === readPrimaryEnvironmentId()
    ? window.location.origin
    : (reachableMachine(environmentId)?.urls[0] ??
      readEnvironment(environmentId)?.displayUrl ??
      null);

/** Sharing actions that throw what the server said, for a card that shows it in place. */
function useSharingActions({ environmentId: askedIn, item }: SharingCard) {
  const gt = useGT();
  const m = useMessages();
  const quiet = { reportFailure: false, reportDefect: false } as const;
  const runCommand = useAtomCommand(multiplayerEnvironment.run, quiet);
  const read = useAtomCommand(multiplayerEnvironment.readPeople, quiet);
  const connect = useAtomCommand(connectPairing, quiet);
  const [made, setMade] = useAtom(cardInvitationAtom(item.id));
  const setMachine = useAtomSet(cardMachineAtom(item.id));

  const messageOf = (error: unknown) =>
    error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : null;
  const act = async (
    environmentId: EnvironmentId,
    input: MultiplayerAction,
  ): Promise<MultiplayerActionResult> => {
    const result = await runCommand({ environmentId, input });
    if (result._tag === "Success") return result.value;
    throw cardError(
      messageOf(squashAtomCommandFailure(result)) ?? gt`That did not work. Try again.`,
    );
  };
  const readPeople = async (environmentId: EnvironmentId) => {
    const result = await read({ environmentId, input: undefined });
    if (result._tag !== "Success" || result.value === null) {
      throw cardError(gt`The environment does not answer. Try again.`);
    }
    if (!result.value.canManage) {
      throw cardError(gt`This app cannot manage who is in that environment.`);
    }
    return result.value;
  };

  return {
    act,
    readPeople,
    pair: async (environmentId: EnvironmentId, url: string) => {
      const { token } = await act(askedIn, { type: "host.open", turnItemId: item.id });
      // The server gives the code only once the card's address answered as this environment.
      setMachine(environmentId);
      const paired = await connect({
        host: url,
        pairingCode: token ?? "",
        expectedEnvironmentId: environmentId,
      });
      if (paired._tag !== "Success") {
        throw cardError(
          messageOf(squashAtomCommandFailure(paired)) ??
            gt`This app could not connect to the machine.`,
        );
      }
    },
    /** Ends no invitation but the one it is asked to replace, and that only while unopened. */
    invite: async (
      environmentId: EnvironmentId,
      invite: NonNullable<SharingRequest["invite"]>,
      options: { readonly reuseAccounts?: ReadonlyArray<string>; readonly replaces?: string },
    ) => {
      const base = addressOf(environmentId);
      if (base === null) throw cardError(gt`This app knows no address for that environment.`);
      const { invites } = await readPeople(environmentId);
      // An earlier attempt made it, and only the card's answer failed.
      if (invites.some((earlier) => earlier.id === made?.inviteId)) return;
      if (
        invites.some(
          (earlier) => earlier.osUser === invite.osUser && earlier.id !== options.replaces,
        )
      ) {
        throw cardError(gt`There already is an invitation for this Linux account.`);
      }
      const { token, inviteId } = await act(environmentId, {
        type: "invite",
        ...invite,
        ttlMinutes: INVITE_TTL_MINUTES,
        ...options,
      });
      setMade({
        url: setPairingTokenOnUrl(new URL(JOIN_PAGE, base), token ?? "").toString(),
        inviteId,
      });
    },
  };
}

/** Answers the card, which tells the agent. Settles to why it could not. */
function useCardAnswer({ environmentId, item }: SharingCard) {
  const m = useMessages();
  const answer = useAtomCommand(peerLinkEnvironment.answerRequest, {
    reportFailure: false,
    reportDefect: false,
  });
  return async (value: PeerLinkRequestAnswerInput["answer"]): Promise<string | null> => {
    const result = await answer({
      environmentId,
      input: { threadId: item.threadId, turnItemId: item.id, answer: value },
    });
    return result._tag === "Success"
      ? null
      : linkRequestFailureMessage(squashAtomCommandFailure(result), m);
  };
}

/**
 * A card an agent put up to share an environment. The agent proposes; this person's own app does
 * it with its own access. The invitation link never leaves the app that made it.
 */
export function SharingRequestCard({
  visibility,
  ...card
}: SharingCard & { readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"] }) {
  const m = useMessages();
  const { item, sharing } = card;
  if (item.linkStatus === "pending" && visibility === "local") return <PendingCard {...card} />;
  const display = linkRequestDisplay(item, visibility, (access) => access, m);
  if (display.kind === "pending") return null;
  const Icon =
    display.kind === "pending-elsewhere"
      ? UsersIcon
      : display.outcome === "linked"
        ? CheckIcon
        : display.outcome === "failed"
          ? XIcon
          : MinusIcon;
  return (
    <>
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
        label={display.label}
      />
      {visibility === "local" &&
      item.linkStatus === "linked" &&
      item.linkedEnvironmentId !== undefined &&
      sharing.invite !== undefined ? (
        <OpenInvitation {...card} sharedId={item.linkedEnvironmentId} invite={sharing.invite} />
      ) : null}
    </>
  );
}

const CARD_CLASSNAME = "flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4";
const ROWS_CLASSNAME = "divide-y divide-border/60 rounded-lg border border-border/60";

/** The invitation after the card was answered: its link, and whoever waits at the door. */
function OpenInvitation({
  sharedId,
  invite,
  ...card
}: SharingCard & {
  readonly sharedId: EnvironmentId;
  readonly invite: NonNullable<SharingRequest["invite"]>;
}) {
  const gt = useGT();
  const people = useAtomValue(multiplayerEnvironment.peopleAtom(sharedId));
  const made = useAtomValue(cardInvitationAtom(card.item.id));
  const run = useMultiplayerAction(sharedId);
  const actions = useSharingActions(card);
  const [busy, during] = useBusy();
  const [error, setError] = useState<string | null>(null);
  const reuse = useAccountReuse(people === null ? [] : accountsUsedBefore(people), [invite.osUser]);
  const open = people?.invites.find(
    ({ osUser, name }) => osUser === invite.osUser && name === invite.name,
  );
  // Used, withdrawn or expired: the answered row says enough.
  if (people === null || !people.canManage || open === undefined) return null;
  const link = made?.inviteId === open.id ? made.url : null;
  return (
    <div className={CARD_CLASSNAME} data-open-invitation>
      <div className={ROWS_CLASSNAME}>
        {link === null || open.claim !== null ? null : (
          <LinkRow label={gt`Link for ${{ name: open.name }}`} url={link} />
        )}
        <InviteRow invite={open} run={run} />
      </div>
      {link === null && open.claim === null ? (
        <>
          <p className="text-xs text-muted-foreground">
            <T>The link was shown once, in the app that made it. A new link replaces it.</T>
          </p>
          <AccountReuseWarning reuse={reuse} disabled={busy} />
          <CardErrorText message={error} />
          <div className="flex justify-end">
            <Button
              size="xs"
              variant="outline"
              disabled={busy || reuse.undecided}
              onClick={() =>
                void during(async () => {
                  setError(null);
                  try {
                    await actions.invite(sharedId, invite, { ...reuse.input, replaces: open.id });
                  } catch (failure) {
                    setError(cardErrorOf(failure));
                  }
                })
              }
            >
              <T>Create a new link</T>
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

const cardErrorOf = (error: unknown) => {
  if (isCardError(error)) return error.message;
  throw error;
};

function CardErrorText({ message }: { readonly message: string | null }) {
  return message === null ? null : (
    <p role="alert" className="text-xs text-destructive">
      {message}
    </p>
  );
}

function PendingCard(card: SharingCard) {
  const { sharing } = card;
  const managed = useManagedEnvironments();
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const sharedId = sharing.environmentId ?? picked ?? managed[0] ?? null;
  const source = useMemberLinkSource(sharedId);
  const picker =
    sharing.environmentId === undefined && managed.length > 1 && sharedId !== null ? (
      <EnvironmentPicker ids={managed} value={sharedId} onChange={setPicked} />
    ) : null;
  // A machine that is shared only now can get this computer's link along with it.
  return sharing.host === undefined || source === null || sharedId === null ? (
    <PendingForm {...card} sharedId={sharedId} picker={picker} link={null} />
  ) : (
    <PendingFormWithLink {...card} sharedId={sharedId} source={source} />
  );
}

function PendingFormWithLink({
  sharedId,
  source,
  ...card
}: SharingCard & {
  readonly sharedId: EnvironmentId;
  readonly source: NonNullable<ReturnType<typeof useMemberLinkSource>>;
}) {
  const link = useMemberLinkOption(sharedId, source);
  return <PendingForm {...card} sharedId={sharedId} picker={null} link={link} />;
}

function PendingForm({
  sharedId,
  picker,
  link,
  ...card
}: SharingCard & {
  readonly sharedId: EnvironmentId | null;
  readonly picker: ReactNode;
  readonly link: ReturnType<typeof useMemberLinkOption> | null;
}) {
  const { item } = card;
  const { host, invite } = card.sharing;
  const gt = useGT();
  const actions = useSharingActions(card);
  const answer = useCardAnswer(card);
  const linkAsMember = useLinkAsMember();
  const people = useAtomValue(
    sharedId === null ? NO_PEOPLE : multiplayerEnvironment.peopleAtom(sharedId),
  );
  const run = useMultiplayerAction(sharedId ?? card.environmentId);
  const label = useEnvironmentLabel(sharedId);
  const canAnswer = useAtomValue(
    peerLinkEnvironment.answerRequest.permissionAtom(card.environmentId),
  );
  const reuse = useAccountReuse(
    host !== undefined || people === null ? [] : accountsUsedBefore(people),
    invite === undefined ? [] : [invite.osUser],
  );
  const [busy, during] = useBusy();
  const [error, setError] = useState<string | null>(null);
  // Only what the machine or the server refused is worth handing to the agent.
  const [failed, setFailed] = useState(false);
  const place = label ?? gt`a shared environment`;
  const isKnown = useEnvironment(sharedId) !== null;
  const machine = useAtomValue(cardMachineAtom(item.id));
  // What this app knows by that ID was never compared with the address on the card.
  const mismatch =
    host !== undefined && isKnown && machine !== sharedId
      ? gt`This app already has the environment this request names, ${{ environment: place }}, so ${{ url: host.url }} was not added and nothing was shared. If they are the same machine, share it under Settings → Sharing & access → People instead.`
      : null;
  const made = useAtomValue(cardInvitationAtom(item.id));
  const earlier =
    mismatch !== null || invite === undefined || people === null
      ? []
      : people.invites.filter(
          (open) => open.osUser === invite.osUser && open.id !== made?.inviteId,
        );
  const ready =
    sharedId !== null &&
    mismatch === null &&
    earlier.length === 0 &&
    (host !== undefined || people?.canManage === true);

  const share = async (environmentId: EnvironmentId) => {
    if (host === undefined) return;
    // After an attempt of this card that failed later on, the machine is already here.
    if (readEnvironment(environmentId) === null) await actions.pair(environmentId, host.url);
    else if (machine !== environmentId) {
      throw cardError(gt`This app already has that environment, so nothing was shared.`);
    }
    const current = await actions.readPeople(environmentId);
    if (current.shared) {
      const owner = current.members.find((member) => member.id === OWNER_MEMBER_ID);
      if (
        owner?.name !== host.name ||
        owner.osUser !== host.osUser ||
        current.servicesUser !== host.servicesUser
      ) {
        throw cardError(gt`That machine is already shared, with other accounts than these.`);
      }
    } else {
      await actions.act(environmentId, {
        type: "share",
        name: host.name,
        osUser: host.osUser,
        servicesUser: host.servicesUser,
        expectUnused: true,
      });
    }
    // Never in the way of sharing: People in Settings says why it failed and tries again.
    if (link !== null && link.choice !== null) await linkAsMember(link.choice, environmentId);
  };
  const finish = async (environmentId: EnvironmentId) => {
    setError(null);
    setFailed(false);
    try {
      await share(environmentId);
      if (invite !== undefined) await actions.invite(environmentId, invite, reuse.input);
    } catch (failure) {
      setError(cardErrorOf(failure));
      setFailed(true);
      return;
    }
    setError(
      await answer({
        type: "shared",
        environmentId,
        label: readEnvironment(environmentId)?.label ?? environmentId,
      }),
    );
  };

  const refusal = mismatch ?? (failed ? error : null);
  return (
    <div data-v2-item-type={item.type} data-sharing-request className={CARD_CLASSNAME}>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium text-foreground">
          {host !== undefined
            ? invite === undefined
              ? gt`Share a new machine`
              : gt`Share a new machine and invite ${{ name: invite.name }}`
            : invite === undefined
              ? gt`Invitations to ${{ environment: place }}`
              : gt`Invite ${{ name: invite.name }} to ${{ environment: place }}`}
        </p>
        {item.reason.trim() ? (
          <p dir={textDirection(item.reason)} className="text-sm text-muted-foreground">
            {item.reason}
          </p>
        ) : null}
      </div>
      {picker}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs [&_dd]:[overflow-wrap:anywhere] [&_dt]:text-muted-foreground">
        {host === undefined ? null : (
          <>
            <dt>
              <T>Machine</T>
            </dt>
            <dd>{host.url}</dd>
            <dt>
              <T>You</T>
            </dt>
            <dd>{gt`${{ name: host.name }} · Linux account ${{ account: host.osUser }}`}</dd>
            <dt>
              <T>Shared services</T>
            </dt>
            <dd>{gt`Linux account ${{ account: host.servicesUser }}`}</dd>
          </>
        )}
        {invite === undefined ? null : (
          <>
            <dt>
              <T>Invitation</T>
            </dt>
            <dd>
              {invite.requiresApproval
                ? gt`${{ name: invite.name }} · Linux account ${{ account: invite.osUser }} · works once, for 1 day · asks you before they get in`
                : gt`${{ name: invite.name }} · Linux account ${{ account: invite.osUser }} · works once, for 1 day`}
            </dd>
          </>
        )}
      </dl>
      {host === undefined ? null : (
        <p className="text-xs text-muted-foreground">
          <T>
            This adds the machine to this app and shares it. The environment you are in stays yours
            alone.
          </T>
        </p>
      )}
      {link === null || host === undefined || mismatch !== null ? null : (
        <MemberLinkOption option={link} memberName={host.name} disabled={busy} />
      )}
      {host === undefined && invite === undefined && people !== null ? (
        people.invites.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No open invitations.</T>
          </p>
        ) : (
          <div className={ROWS_CLASSNAME}>
            {people.invites.map((open) => (
              <InviteRow key={open.id} invite={open} run={run} />
            ))}
          </div>
        )
      ) : null}
      {earlier.length === 0 ? null : (
        <>
          <p className="text-xs text-muted-foreground">
            <T>
              There already is an invitation for this Linux account. Answer or revoke it before you
              create another.
            </T>
          </p>
          <div className={ROWS_CLASSNAME}>
            {earlier.map((open) => (
              <InviteRow key={open.id} invite={open} run={run} />
            ))}
          </div>
        </>
      )}
      <AccountReuseWarning reuse={reuse} disabled={busy} />
      {ready || mismatch !== null || earlier.length > 0 ? null : (
        <p className="text-xs text-muted-foreground">
          {sharedId === null ? (
            <T>This app is not connected to a shared environment that you run.</T>
          ) : (
            <T>
              This app is not connected to <Var>{place}</Var> as its owner. Add it under Settings →
              Environments first.
            </T>
          )}
        </p>
      )}
      <CardErrorText message={error ?? mismatch} />
      {canAnswer ? (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          {refusal !== null ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void during(async () =>
                  setError((await answer({ type: "sharing-failed", failure: refusal })) ?? error),
                )
              }
            >
              <T>Let the agent fix it</T>
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => void during(async () => setError(await answer({ type: "decline" })))}
          >
            <T>Decline</T>
          </Button>
          <Button
            size="xs"
            disabled={busy || !ready || reuse.undecided}
            onClick={() => {
              if (sharedId !== null) void during(() => finish(sharedId));
            }}
          >
            {host !== undefined
              ? invite === undefined
                ? gt`Share it`
                : gt`Share and create invitation`
              : invite === undefined
                ? gt`Done`
                : gt`Create invitation`}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>Only the owner can answer this.</T>
        </p>
      )}
    </div>
  );
}

function EnvironmentPicker({
  ids,
  value,
  onChange,
}: {
  readonly ids: ReadonlyArray<EnvironmentId>;
  readonly value: EnvironmentId;
  readonly onChange: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const label = useEnvironmentLabel(value);
  return (
    <Select value={value} onValueChange={(next) => onChange(next as EnvironmentId)}>
      <SelectTrigger size="sm" className="w-full" aria-label={gt`Shared environment`}>
        <SelectValue>{label ?? value}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {ids.map((id) => (
          <SelectItem hideIndicator key={id} value={id}>
            {readEnvironment(id)?.label ?? id}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
