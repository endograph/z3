import {
  MEMBER_LINK_DEFAULT_ACCESS,
  type MemberLinkStanding,
} from "@t3tools/client-runtime/member-link";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { MemberLinkAccess } from "@t3tools/contracts/multiplayer";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import {
  type MemberLinkChoice,
  type MemberLinkSource,
  useLinkAsMember,
  useMemberLinkFailure,
  useMemberLinkSource,
  useMemberLinkStanding,
} from "~/state/memberLinks";
import { accessConfig } from "../auth/ConnectAgentSurface";
import { useForgetPeerLink } from "../settings/LinkedEnvironmentsSettings";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { MultiplayerItemRow } from "./MultiplayerItemRow";

function AccessSelect({
  value,
  onChange,
  disabled,
}: {
  readonly value: MemberLinkAccess;
  readonly onChange: (access: MemberLinkAccess) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next as MemberLinkAccess);
      }}
    >
      <SelectTrigger size="sm" className="w-full sm:w-44" aria-label={gt`Access level`}>
        <SelectValue>{m(accessConfig[value].label)}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {MemberLinkAccess.literals.map((option) => (
          <SelectItem hideIndicator key={option} value={option}>
            {m(accessConfig[option].label)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

const replacesLink = (standing: MemberLinkStanding) =>
  standing.kind === "unconfirmed" && standing.replaces;

/**
 * The option to link, checked unless that could replace a link. `choice` is null while it is off
 * or while neither side has said whether a link exists.
 */
export function useMemberLinkOption(sharedId: EnvironmentId, source: MemberLinkSource) {
  const standing = useMemberLinkStanding(sharedId, source);
  const [picked, setPicked] = useState<boolean | null>(null);
  const [access, setAccess] = useState<MemberLinkAccess>(MEMBER_LINK_DEFAULT_ACCESS);
  const available = standing.kind === "none" || standing.kind === "unconfirmed";
  const checked = available && (picked ?? standing.kind === "none");
  return {
    source,
    standing,
    available,
    checked,
    setChecked: setPicked,
    access,
    setAccess,
    choice: checked
      ? ({ source, access, replaces: replacesLink(standing) } satisfies MemberLinkChoice)
      : null,
  };
}

export function MemberLinkOption({
  option,
  memberName,
  disabled,
}: {
  readonly option: ReturnType<typeof useMemberLinkOption>;
  readonly memberName: string;
  readonly disabled: boolean;
}) {
  const { source, standing } = option;
  if (standing.kind === "linked") {
    return (
      <p className="text-sm text-muted-foreground">
        {standing.link.status === "reachable" ? (
          <T>
            <Var>{source.label}</Var> can already start work here as <Var>{memberName}</Var>.
          </T>
        ) : (
          <T>
            <Var>{source.label}</Var> is linked as <Var>{memberName}</Var> but cannot reach this
            environment right now.
          </T>
        )}
      </p>
    );
  }
  return (
    <div className="space-y-2 rounded-lg border border-border/60 p-3" data-member-link-option>
      <label className="flex cursor-pointer items-start gap-2.5 text-sm has-data-disabled:cursor-default">
        <Checkbox
          checked={option.checked}
          disabled={disabled || !option.available}
          onCheckedChange={(checked) => option.setChecked(checked)}
        />
        <span className="min-w-0 space-y-0.5">
          <span className="block font-medium text-foreground">
            <T>
              Let <Var>{source.label}</Var> start work here as <Var>{memberName}</Var>
            </T>
          </span>
          <span className="block text-xs text-muted-foreground">
            {standing.kind === "unconfirmed" ? (
              standing.replaces ? (
                <T>
                  There already is a link between the two that is not confirmed as yours. This
                  replaces it.
                </T>
              ) : (
                <T>
                  This environment knows an earlier link that <Var>{source.label}</Var> no longer
                  has.
                </T>
              )
            ) : (
              <T>
                Your agents there can then send tasks here. Nothing here can reach{" "}
                <Var>{source.label}</Var>.
              </T>
            )}
          </span>
        </span>
      </label>
      {option.checked ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pl-7 text-xs">
          <span className="text-muted-foreground">
            <T>Access level</T>
          </span>
          <AccessSelect value={option.access} onChange={option.setAccess} disabled={disabled} />
        </div>
      ) : null}
    </div>
  );
}

/** The link from this computer's environment, with the way in and out of it. */
export function MemberLinkSettings({
  environmentId,
  memberName,
}: {
  readonly environmentId: EnvironmentId;
  readonly memberName: string;
}) {
  const source = useMemberLinkSource(environmentId);
  return source === null ? null : (
    <MemberLinkRow sharedId={environmentId} source={source} memberName={memberName} />
  );
}

function MemberLinkRow({
  sharedId,
  source,
  memberName,
}: {
  readonly sharedId: EnvironmentId;
  readonly source: MemberLinkSource;
  readonly memberName: string;
}) {
  const gt = useGT();
  const standing = useMemberLinkStanding(sharedId, source);
  const failure = useMemberLinkFailure(sharedId);
  const linkAsMember = useLinkAsMember();
  const [access, setAccess] = useState<MemberLinkAccess>(MEMBER_LINK_DEFAULT_ACCESS);
  const [busy, setBusy] = useState(false);
  if (standing.kind === "linked") {
    return <LinkedRow source={source} link={standing.link} memberName={memberName} />;
  }
  return (
    <MultiplayerItemRow
      title={gt`Let ${{ source: source.label }} start work here as ${{ name: memberName }}`}
      description={
        failure !== null
          ? gt`Not linked: ${{ reason: failure }}`
          : standing.kind === "unconfirmed"
            ? standing.replaces
              ? gt`There already is a link between the two that is not confirmed as yours. Linking replaces it.`
              : gt`This environment knows an earlier link that ${{ source: source.label }} no longer has.`
            : standing.kind === "unknown"
              ? gt`Checking for a link…`
              : gt`Your agents there can then send tasks here. Nothing here can reach ${{ source: source.label }}.`
      }
    >
      <AccessSelect value={access} onChange={setAccess} disabled={busy} />
      <Button
        size="xs"
        variant="outline"
        disabled={busy || standing.kind === "unknown"}
        onClick={async () => {
          setBusy(true);
          await linkAsMember({ source, access, replaces: replacesLink(standing) }, sharedId);
          setBusy(false);
        }}
      >
        {replacesLink(standing)
          ? gt`Replace link`
          : failure !== null
            ? gt({ context: "verb, try to link again" })`Retry`
            : gt({ context: "verb, links an environment" })`Link`}
      </Button>
    </MultiplayerItemRow>
  );
}

function LinkedRow({
  source,
  link,
  memberName,
}: {
  readonly source: MemberLinkSource;
  readonly link: PeerLinkSummary;
  readonly memberName: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { busy, forget } = useForgetPeerLink(source.environmentId, link);
  return (
    <MultiplayerItemRow
      title={gt`${{ source: source.label }} can start work here as ${{ name: memberName }}`}
      description={
        <>
          {gt`Access level · ${{ access: m(accessConfig[link.access].label) }}`}
          {link.status === "reachable" ? null : (
            <span className="block">{gt`${{ source: source.label }} cannot reach this environment right now.`}</span>
          )}
        </>
      }
    >
      <Button size="xs" variant="destructive-outline" disabled={busy} onClick={() => void forget()}>
        {gt({ context: "verb, end a link between environments" })`Unlink`}
      </Button>
    </MultiplayerItemRow>
  );
}
