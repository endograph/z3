import type { MemberInvite, MultiplayerAction } from "@t3tools/contracts/multiplayer";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { formatChatTimestampTooltip } from "~/timestampFormat";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { shareInvitationUrl } from "./invitationLinks";
import { MultiplayerItemRow } from "./MultiplayerItemRow";

/** Keeps a button off until the server answered. */
export function useBusy() {
  const [busy, setBusy] = useState(false);
  return [
    busy,
    async (action: () => Promise<unknown>) => {
      setBusy(true);
      await action();
      setBusy(false);
    },
  ] as const;
}

/** An open invitation, or the device that opened it and waits for the owner. */
export function InviteRow({
  invite,
  run,
}: {
  readonly invite: MemberInvite;
  readonly run: (action: MultiplayerAction) => Promise<unknown>;
}) {
  const gt = useGT();
  const [busy, during] = useBusy();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { claim } = invite;
  if (claim === null) {
    return (
      <MultiplayerItemRow
        title={
          <T>
            Invitation for <Var>{invite.name}</Var>
          </T>
        }
        description={gt`Linux account ${{ account: invite.osUser }} · works once, until ${{
          time: formatChatTimestampTooltip(invite.expiresAt, timestampFormat),
        }}`}
      >
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => void during(() => run({ type: "invite.revoke", inviteId: invite.id }))}
        >
          {gt({ context: "verb, withdraw an invitation" })`Revoke`}
        </Button>
      </MultiplayerItemRow>
    );
  }
  const answer = (approve: boolean) =>
    void during(() =>
      run({ type: "invite.answer", inviteId: invite.id, approve, code: claim.code }),
    );
  return (
    <MultiplayerItemRow
      title={
        <T>
          <Var>{invite.name}</Var> wants to join ·{" "}
          <span className="font-mono tabular-nums">
            <Var>{claim.code}</Var>
          </span>
        </T>
      }
      description={<T>Approve only if they read you this same code.</T>}
    >
      <Button size="xs" variant="destructive-outline" disabled={busy} onClick={() => answer(false)}>
        <T>Deny</T>
      </Button>
      <Button size="xs" disabled={busy} onClick={() => answer(true)}>
        <T>Approve</T>
      </Button>
    </MultiplayerItemRow>
  );
}

/** A link that is a credential, shown to this person only. */
export function LinkRow({
  label,
  url: directUrl,
}: {
  readonly label: string;
  readonly url: string;
}) {
  const gt = useGT();
  const url = shareInvitationUrl(directUrl);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <MultiplayerItemRow title={label} description={<T>Opens once. Send it to that person only.</T>}>
      <Input
        readOnly
        size="sm"
        font="mono"
        aria-label={label}
        value={url}
        onFocus={(event) => event.currentTarget.select()}
      />
      <Button size="xs" variant="outline" onClick={() => copyToClipboard(url)}>
        {isCopied ? gt`Copied` : gt({ context: "verb, copy a link" })`Copy`}
      </Button>
    </MultiplayerItemRow>
  );
}
