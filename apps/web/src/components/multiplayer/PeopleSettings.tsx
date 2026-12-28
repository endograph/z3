import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH,
  type Member,
  type MultiplayerAction,
  type MultiplayerPeople,
} from "@t3tools/contracts/multiplayer";
import { setPairingTokenOnUrl } from "@t3tools/shared/remote";
import { part, plural, T, useGT } from "gt-react";
import { type ReactNode, useId, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useEnvironment } from "~/state/environments";
import { type MemberLinkSource, useLinkAsMember, useMemberLinkSource } from "~/state/memberLinks";
import { multiplayerEnvironment } from "~/state/threads";
import { ITEM_ROW_CLASSNAME } from "../settings/itemRows";
import { SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { MemberAvatar } from "./MemberAvatar";
import { MemberLinkOption, MemberLinkSettings, useMemberLinkOption } from "./MemberLinkControls";
import { InviteRow, LinkRow, useBusy } from "./InviteRows";
import { MultiplayerItemRow } from "./MultiplayerItemRow";
import { SetUpSharedMachine } from "./SetUpSharedMachine";
import { useMultiplayerAction } from "./useMultiplayerAction";

type Run = ReturnType<typeof useMultiplayerAction>;

/** Who works in this environment, each with their own logins. */
export function PeopleSettings({
  environmentId,
  baseUrl,
  id,
  title,
}: {
  readonly environmentId: EnvironmentId;
  /** Where other browsers open this environment. */
  readonly baseUrl: string;
  readonly id: string;
  readonly title: ReactNode;
}) {
  const gt = useGT();
  const people = useAtomValue(multiplayerEnvironment.peopleAtom(environmentId));
  const run = useMultiplayerAction(environmentId);
  const isLinux = useEnvironment(environmentId)?.serverConfig?.environment.platform.os === "linux";
  const [link, setLink] = useState<{ readonly label: string; readonly url: string } | null>(null);
  const [editsName, setEditsName] = useState(false);
  if (people === null || (!people.shared && !people.canManage)) return null;

  const createLink = async (label: string, path: string, action: MultiplayerAction) => {
    const result = await run(action);
    if (result?.token === undefined) return false;
    setLink({ label, url: setPairingTokenOnUrl(new URL(path, baseUrl), result.token).toString() });
    return true;
  };

  const me = people.members.find((member) => member.id === people.me);

  return (
    <SettingsSection
      id={id}
      title={title}
      description={
        people.shared
          ? gt`Everyone here sees every thread. Agents and terminals use the logins of the person they work for.`
          : isLinux
            ? gt`Work with people you trust on this Linux machine. Everyone will see all threads here, including earlier ones. Each of you gets a folder here for your own logins.`
            : gt`Work with people you trust in one environment. It has to run on Linux.`
      }
    >
      {people.shared ? (
        <>
          {people.problem === null ? null : (
            <HostProblemRow people={people} problem={people.problem} run={run} />
          )}
          {people.members
            .filter((member) => !member.removed)
            .map((member) => (
              <MemberRow
                key={member.id}
                member={member}
                people={people}
                onEditName={() => setEditsName(!editsName)}
                onLink={() =>
                  createLink(gt`Device link for ${{ name: member.name }}`, "/pair", {
                    type: "device.link",
                    memberId: member.id,
                  })
                }
                onRemove={async () => {
                  const confirmed = await requestConfirmDialog(
                    gt`Remove ${{ name: member.name }}?\nTheir devices are signed out and their agents stop. Their messages stay.`,
                    { variant: "destructive" },
                  );
                  if (confirmed) await run({ type: "member.remove", memberId: member.id });
                }}
              />
            ))}
          {people.invites.map((invite) => (
            <InviteRow
              key={invite.id}
              invite={invite}
              run={(action) => {
                setLink(null);
                return run(action);
              }}
            />
          ))}
          {link === null ? null : <LinkRow key={link.url} {...link} />}
          {editsName && people.canManage && me !== undefined ? (
            <ShareForm run={run} currentName={me.name} onShared={() => setEditsName(false)} />
          ) : null}
          {people.canManage ? (
            <InviteForm
              onInvite={(invite) =>
                createLink(gt`Invitation for ${{ name: invite.name }}`, "/join", {
                  type: "invite",
                  ...invite,
                })
              }
            />
          ) : null}
          <InstructionsRow
            key={people.instructions}
            instructions={people.instructions}
            canEdit={people.canManage}
            run={run}
          />
          {me === undefined ? null : (
            <MemberLinkSettings environmentId={environmentId} memberName={me.name} />
          )}
        </>
      ) : (
        <>
          {isLinux ? <TurnOnSharing environmentId={environmentId} run={run} /> : null}
          <SetUpSharedMachine />
        </>
      )}
    </SettingsSection>
  );
}

/** Sharing again has the server look at the machine again. */
const checkAgain = (people: MultiplayerPeople, run: Run) => {
  const owner = people.members.find((member) => member.id === people.me);
  return owner === undefined ? Promise.resolve(null) : run({ type: "share", name: owner.name });
};

function HostProblemRow({
  people,
  problem,
  run,
}: {
  readonly people: MultiplayerPeople;
  readonly problem: string;
  readonly run: Run;
}) {
  const [busy, during] = useBusy();
  return (
    <MultiplayerItemRow
      title={
        <span className="text-destructive">
          <T>Nobody's work can start here</T>
        </span>
      }
      description={problem}
    >
      {people.canManage ? (
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => void during(() => checkAgain(people, run))}
        >
          <T>Check again</T>
        </Button>
      ) : null}
    </MultiplayerItemRow>
  );
}

function InstructionsRow({
  instructions,
  canEdit,
  run,
}: {
  readonly instructions: string;
  readonly canEdit: boolean;
  readonly run: Run;
}) {
  const gt = useGT();
  const [text, setText] = useState(instructions);
  const [busy, during] = useBusy();
  if (!canEdit && instructions === "") return null;
  const description = canEdit
    ? gt`Every agent here gets this text with its work. People see it before they join. It guides agents and does not restrict them.`
    : gt`Every agent here gets this text with its work. The owner writes it.`;
  return (
    <div className={`${ITEM_ROW_CLASSNAME} flex flex-col gap-3`}>
      <div className="space-y-1">
        <h3 className="text-sm font-medium text-foreground">
          <T>Instructions for agents here</T>
        </h3>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      {canEdit ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void during(() => run({ type: "instructions.set", text }));
          }}
        >
          <Textarea
            size="sm"
            rows={4}
            aria-label={gt`Instructions for agents here`}
            maxLength={ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH}
            placeholder={gt`For example: ask before changing the database schema.`}
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy || text.trim() === instructions}>
              {gt({ context: "verb, save a form" })`Save`}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{instructions}</p>
      )}
    </div>
  );
}

function MemberRow({
  member,
  people,
  onEditName,
  onLink,
  onRemove,
}: {
  readonly member: Member;
  readonly people: MultiplayerPeople;
  readonly onEditName: () => void;
  readonly onLink: () => Promise<unknown>;
  readonly onRemove: () => Promise<unknown>;
}) {
  const gt = useGT();
  const [busy, during] = useBusy();
  const isMe = member.id === people.me;
  const devices = gt`${plural(
    { count: member.devices },
    {
      one: part`${{ count: member.devices }} device`,
      other: part`${{ count: member.devices }} devices`,
    },
  )}`;
  return (
    <MultiplayerItemRow
      title={
        <>
          <MemberAvatar member={member} />
          <span className="truncate">{member.name}</span>
          {isMe ? (
            <span className="font-normal text-muted-foreground">
              {gt({ context: "marks yourself in a list of people" })`You`}
            </span>
          ) : null}
        </>
      }
      description={devices}
    >
      {people.canManage && isMe ? (
        <Button size="xs" variant="ghost-muted" onClick={onEditName}>
          <T>Change name</T>
        </Button>
      ) : null}
      {isMe || people.canManage ? (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void during(onLink)}>
          <T>Link a device</T>
        </Button>
      ) : null}
      {people.canManage && !isMe ? (
        <Button
          size="xs"
          variant="destructive-outline"
          disabled={busy}
          onClick={() => void during(onRemove)}
        >
          {gt({ context: "verb, remove a person" })`Remove`}
        </Button>
      ) : null}
    </MultiplayerItemRow>
  );
}

function Field({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        size="sm"
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </div>
  );
}

/** Turning on sharing from another computer's app can link that computer in one go. */
function TurnOnSharing({
  environmentId,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: Run;
}) {
  const source = useMemberLinkSource(environmentId);
  return source === null ? (
    <ShareForm run={run} />
  ) : (
    <TurnOnSharingWithLink environmentId={environmentId} run={run} source={source} />
  );
}

function TurnOnSharingWithLink({
  environmentId,
  run,
  source,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: Run;
  readonly source: MemberLinkSource;
}) {
  const option = useMemberLinkOption(environmentId, source);
  const linkAsMember = useLinkAsMember();
  const { choice } = option;
  return (
    <ShareForm
      run={run}
      renderOption={(name, busy) => (
        <MemberLinkOption option={option} memberName={name} disabled={busy} />
      )}
      onShared={async () => {
        if (choice !== null) await linkAsMember(choice, environmentId);
      }}
    />
  );
}

function ShareForm({
  run,
  currentName,
  renderOption,
  onShared,
}: {
  readonly run: Run;
  /** While changing it in an environment that is shared already. */
  readonly currentName?: string;
  readonly renderOption?: (name: string, busy: boolean) => ReactNode;
  readonly onShared?: () => void | Promise<void>;
}) {
  const gt = useGT();
  const [busy, during] = useBusy();
  const [name, setName] = useState(currentName ?? "");
  return (
    <form
      className={`${ITEM_ROW_CLASSNAME} flex flex-col gap-3`}
      onSubmit={(event) => {
        event.preventDefault();
        void during(async () => {
          const done = await run({ type: "share", name: name.trim() });
          if (done !== null) await onShared?.();
        });
      }}
    >
      <Field label={gt`Your name`} value={name} onChange={setName} />
      {currentName === undefined ? (
        <p className="text-xs text-muted-foreground">
          <T>
            T3 Code first checks that the Linux account it runs as holds no logins, since everyone's
            work runs as that account.
          </T>
        </p>
      ) : null}
      {renderOption?.(name.trim() || gt`you`, busy)}
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={busy || name.trim() === ""}>
          {currentName === undefined ? (
            <T>Turn on sharing</T>
          ) : (
            gt({ context: "verb, save a form" })`Save`
          )}
        </Button>
      </div>
    </form>
  );
}

const INVITE_MINUTES = { hour: 60, day: 24 * 60, week: 7 * 24 * 60 } as const;
type InviteTime = keyof typeof INVITE_MINUTES;

function InviteForm({
  onInvite,
}: {
  readonly onInvite: (
    invite: Omit<Extract<MultiplayerAction, { type: "invite" }>, "type">,
  ) => Promise<boolean>;
}) {
  const gt = useGT();
  const [busy, during] = useBusy();
  const [name, setName] = useState("");
  const approvalId = useId();
  const [requiresApproval, setRequiresApproval] = useState(false);
  const [time, setTime] = useState<InviteTime>("day");
  const times: Record<InviteTime, string> = {
    hour: gt`For 1 hour`,
    day: gt`For 1 day`,
    week: gt`For 7 days`,
  };
  return (
    <form
      className={`${ITEM_ROW_CLASSNAME} flex flex-col gap-3`}
      onSubmit={(event) => {
        event.preventDefault();
        void during(async () => {
          const invited = await onInvite({
            name: name.trim(),
            requiresApproval,
            ttlMinutes: INVITE_MINUTES[time],
          });
          if (invited) setName("");
        });
      }}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <Field label={gt`Name`} value={name} onChange={setName} />
        <Select value={time} onValueChange={(value) => setTime(value as InviteTime)}>
          <SelectTrigger size="sm" className="w-full sm:w-32" aria-label={gt`Invitation works`}>
            <SelectValue>{times[time]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {(Object.keys(INVITE_MINUTES) as InviteTime[]).map((key) => (
              <SelectItem hideIndicator key={key} value={key}>
                {times[key]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Switch
            id={approvalId}
            checked={requiresApproval}
            onCheckedChange={setRequiresApproval}
          />
          <Label htmlFor={approvalId}>
            <T>Ask me before they get in</T>
          </Label>
        </div>
        <Button type="submit" size="sm" disabled={busy || name.trim() === ""}>
          <T>Create invitation</T>
        </Button>
      </div>
    </form>
  );
}
