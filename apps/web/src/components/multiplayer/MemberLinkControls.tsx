import {
  MEMBER_LINK_DEFAULT_ACCESS,
  type MemberLinkStanding,
} from "@t3tools/client-runtime/member-link";
import { PERSONAL_TOOLS_NOTE } from "@t3tools/client-runtime/member-join";
import type { MemberLinkSource } from "@t3tools/client-runtime/state/member-links";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { MemberLinkAccess } from "@t3tools/contracts/multiplayer";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import {
  useLinkAsMember,
  useMemberLinkFailure,
  useMemberLinkSource,
  useMemberLinkStanding,
} from "~/state/memberLinks";
import { useOwnSignIn } from "~/state/multiplayer";
import { accessConfig } from "../auth/ConnectAgentSurface";
import { useForgetPeerLink } from "../settings/LinkedEnvironmentsSettings";
import { Label } from "../ui/label";
import { Checkbox } from "../ui/checkbox";
import { Button } from "../ui/button";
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
 * The link from this computer's environment, with the way in and out of it. `offerOnly` leaves it
 * out once it is made.
 */
export function MemberLinkSettings({
  environmentId,
  memberName,
  offerOnly = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly memberName: string;
  readonly offerOnly?: boolean;
}) {
  const source = useMemberLinkSource(environmentId);
  return source === null ? null : (
    <MemberLinkRow
      sharedId={environmentId}
      source={source}
      memberName={memberName}
      offerOnly={offerOnly}
    />
  );
}

function MemberLinkRow({
  sharedId,
  source,
  memberName,
  offerOnly,
}: {
  readonly sharedId: EnvironmentId;
  readonly source: MemberLinkSource;
  readonly memberName: string;
  readonly offerOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const standing = useMemberLinkStanding(sharedId, source);
  const failure = useMemberLinkFailure(sharedId);
  const linkAsMember = useLinkAsMember();
  const [access, setAccess] = useState<MemberLinkAccess>(MEMBER_LINK_DEFAULT_ACCESS);
  const [busy, setBusy] = useState(false);
  // Each device signs in for itself at a commons with its own sign-in service.
  const ownSignIn = useOwnSignIn(sharedId);
  const canEnroll = source.supportsEnrollment === true && !ownSignIn;
  const [enrollDevices, setEnrollDevices] = useState(true);
  if (offerOnly && (standing.kind === "linked" || standing.kind === "unknown")) return null;
  if (standing.kind === "linked") {
    return (
      <LinkedRow sharedId={sharedId} source={source} link={standing.link} memberName={memberName} />
    );
  }
  return (
    <MultiplayerItemRow
      title={gt`Let ${{ source: source.label }} start work here as ${{ name: memberName }}`}
      description={
        <>
          {failure !== null
            ? gt`Not linked: ${{ reason: failure }}`
            : standing.kind === "unconfirmed"
              ? standing.replaces
                ? gt`There already is a link between the two that is not confirmed as yours. Linking replaces it.`
                : gt`This environment knows an earlier link that ${{ source: source.label }} no longer has.`
              : standing.kind === "unknown"
                ? gt`Checking for a link…`
                : gt`Your agents there can then send tasks here. Nothing here can start work on ${{ source: source.label }}.`}
          <span className="block">{m(PERSONAL_TOOLS_NOTE)}</span>
        </>
      }
    >
      {canEnroll ? (
        <Label>
          <Checkbox checked={enrollDevices} disabled={busy} onCheckedChange={setEnrollDevices} />
          {gt`Add other devices automatically`}
        </Label>
      ) : null}
      <AccessSelect value={access} onChange={setAccess} disabled={busy} />
      <Button
        size="xs"
        variant="outline"
        disabled={busy || standing.kind === "unknown"}
        onClick={async () => {
          setBusy(true);
          await linkAsMember(
            {
              source,
              access,
              enrollDevices: canEnroll && enrollDevices,
              replaces: replacesLink(standing),
            },
            sharedId,
          );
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
  sharedId,
  source,
  link,
  memberName,
}: {
  readonly source: MemberLinkSource;
  readonly sharedId: EnvironmentId;
  readonly link: PeerLinkSummary;
  readonly memberName: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const linkAsMember = useLinkAsMember();
  const failure = useMemberLinkFailure(sharedId);
  const ownSignIn = useOwnSignIn(sharedId);
  const canEnroll = source.supportsEnrollment === true && !ownSignIn;
  const [changing, setChanging] = useState(false);
  const { busy, forget } = useForgetPeerLink(source.environmentId, link);
  return (
    <MultiplayerItemRow
      title={gt`${{ source: source.label }} can start work here as ${{ name: memberName }}`}
      description={
        <>
          {gt`Access level · ${{ access: m(accessConfig[link.access].label) }}`}
          {failure ? <span className="block">{failure}</span> : null}
          {link.status === "reachable" ? null : (
            <span className="block">{gt`${{ source: source.label }} cannot reach this environment right now.`}</span>
          )}
        </>
      }
    >
      <AccessSelect
        value={link.access}
        disabled={busy || changing}
        onChange={async (access) => {
          setChanging(true);
          await linkAsMember(
            {
              source,
              access,
              replaces: true,
              replaceSessionId: link.sessionId,
              enrollDevices: link.enrollDevices === true,
            },
            sharedId,
          );
          setChanging(false);
        }}
      />
      {canEnroll ? (
        <Label>
          <Checkbox
            checked={link.enrollDevices === true}
            disabled={busy || changing}
            onCheckedChange={async (enrollDevices) => {
              setChanging(true);
              await linkAsMember(
                {
                  source,
                  access: link.access,
                  replaces: true,
                  replaceSessionId: link.sessionId,
                  enrollDevices,
                },
                sharedId,
              );
              setChanging(false);
            }}
          />
          {gt`Add other devices automatically`}
        </Label>
      ) : null}
      <Button
        size="xs"
        variant="destructive-outline"
        disabled={busy || changing}
        onClick={() => void forget()}
      >
        {gt({ context: "verb, end a link between environments" })`Unlink`}
      </Button>
    </MultiplayerItemRow>
  );
}
