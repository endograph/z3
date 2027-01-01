import { MEMBER_NAME_MAX_LENGTH, memberStatus } from "@t3tools/client-runtime/commons-share";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import {
  isMemberLinkUsed,
  isSignInLink,
  memberActions,
  newMemberLink,
  type NewMemberLink,
} from "@t3tools/client-runtime/member-people";
import { SIGN_IN_WITH_INVITED_EMAIL } from "@t3tools/client-runtime/own-sign-in";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Member, MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { useEnvironmentPresentation } from "../../state/presentation";
import { PairingQrCode, SendLinkRows } from "../settings/access/PairingLinkDetails";
import { usePairingEndpoints } from "../settings/access/useEnvironmentAccess";
import { SettingsSelectRow } from "../settings/components/SettingsSelectRow";
import { MemberAvatar } from "./MemberAvatar";
import { sharedPairingUrl } from "./pairingLinks";
import { useMultiplayer, useMultiplayerAction, useOwnSignIn } from "./useMultiplayer";

/** One person in a list of them. It opens only for those who may do something about them. */
export function MemberRow({
  people,
  member,
  onOpen,
}: {
  readonly people: MultiplayerPeople;
  readonly member: Member;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { isMe, canLinkDevice } = memberActions(people, member);
  const row = {
    leading: <MemberAvatar name={member.name} />,
    label: member.name,
    description: [member.email, memberStatus(member, m)].filter(Boolean).join(" · "),
    ...(isMe ? { detail: gt({ context: "marks yourself in a list of people" })`You` } : {}),
  };
  // A page about someone else has nothing for people who can't manage them.
  return canLinkDevice ? <ListRow {...row} onPress={onOpen} /> : <ListRowLayout {...row} />;
}

/** What this person may do with one person of a commons, themselves included. */
export function PersonDetails({
  environmentId,
  people,
  member,
  connected,
  onRemoved,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
  readonly member: Member;
  readonly connected: boolean;
  readonly onRemoved: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const memberId = member.id;
  const run = useMultiplayerAction(environmentId);
  const ownSignIn = useOwnSignIn(environmentId);
  const [link, setLink] = useState<NewMemberLink | null>(null);
  const [busy, setBusy] = useState<"link" | "name" | "key" | "remove" | null>(null);
  const { canRename, canLinkDevice, canRemove, removableKeys } = memberActions(people, member);
  const during = async (what: NonNullable<typeof busy>, action: () => Promise<unknown>) => {
    setBusy(what);
    await action();
    setBusy(null);
  };
  const createLink = () =>
    during("link", async () => {
      const action = { type: "device.link", memberId } as const;
      const result = await run(action);
      if (result) setLink(newMemberLink(people, member.name, action, result));
    });
  const rename = (value: string) => {
    const name = value.trim().slice(0, MEMBER_NAME_MAX_LENGTH);
    if (name === "" || name === member.name) return;
    void during("name", () => run({ type: "name.set", name }));
  };
  const remove = () =>
    during("remove", async () => {
      if (await run({ type: "member.remove", memberId })) onRemoved();
    });
  const disabled = !connected || busy !== null;
  const shownLink = link !== null && !isMemberLinkUsed(people, link) ? link : null;
  return (
    <>
      {shownLink === null ? null : (
        <MemberLink
          key={shownLink.token}
          environmentId={environmentId}
          link={shownLink}
          isMine={memberId === people.me}
        />
      )}
      <ListSection
        separated
        footer={
          member.devices === 0
            ? gt`A new link replaces the one they have not used.`
            : ownSignIn
              ? gt`To add a browser or phone, open the link there and sign in with the invited email.`
              : gt`A link signs in one more browser or phone as ${{ name: member.name }}.`
        }
      >
        <ListRowLayout
          leading={<MemberAvatar name={member.name} />}
          label={member.name}
          description={[member.email, memberStatus(member, m)].filter(Boolean).join(" · ")}
        />
        {canRename ? (
          <ListActionRow
            icon="pencil"
            label={gt`Change name`}
            disabled={disabled}
            loading={busy === "name"}
            onPress={() =>
              void Dialog.prompt({
                title: gt`Your name`,
                message: gt`Others in the commons see it.`,
                initialValue: member.name,
                confirmText: gt({ context: "verb, save a form" })`Save`,
                onConfirm: rename,
              })
            }
          />
        ) : null}
        {canLinkDevice ? (
          <ListActionRow
            icon="link"
            label={member.devices === 0 ? gt`New link` : gt`Add a device`}
            disabled={disabled}
            loading={busy === "link"}
            onPress={() => void createLink()}
          />
        ) : null}
      </ListSection>
      {removableKeys.map((keyId) => (
        <ListSection key={keyId}>
          <Text selectable textRole="footnote" className="px-4 py-3 font-mono text-foreground">
            {keyId}
          </Text>
          <ListActionRow
            icon="xmark.circle"
            tone="danger"
            label={gt`Remove key`}
            disabled={disabled}
            onPress={() =>
              void Dialog.confirm({
                title: gt`Remove this key and sign out its devices?`,
                confirmText: gt`Remove key`,
                destructive: true,
                onConfirm: () =>
                  void during("key", () => run({ type: "member.key.remove", memberId, keyId })),
              })
            }
          />
        </ListSection>
      ))}
      {canRemove ? (
        <ListSection>
          <ListActionRow
            icon="xmark.circle"
            tone="danger"
            label={gt`Remove from the commons`}
            disabled={disabled}
            loading={busy === "remove"}
            onPress={() =>
              void Dialog.confirm({
                title: gt`Remove ${{ name: member.name }}?`,
                message: gt`Their devices are signed out, their agents stop, and their coding agent accounts are signed out here. Their messages stay, and so do other logins they added.`,
                confirmText: gt({ context: "verb, remove a person" })`Remove`,
                destructive: true,
                onConfirm: () => void remove(),
              })
            }
          />
        </ListSection>
      ) : null}
    </>
  );
}

/** The link that lets a person or their next device in. Only the screen that made it has it. */
export function MemberLink(props: {
  readonly environmentId: EnvironmentId;
  readonly link: NewMemberLink;
  readonly isMine?: boolean;
  /** Among several links, their codes would be easy to mix up. */
  readonly hidesCode?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const ownSignIn = useOwnSignIn(props.environmentId);
  const { link } = props;
  const endpoints = usePairingEndpoints(props.environmentId);
  const [endpointId, setEndpointId] = useState<string | null>(null);
  const endpoint = endpoints.find(({ id }) => id === endpointId) ?? endpoints[0];
  const title = gt`Link for ${{ name: link.name }}`;
  if (endpoint === undefined) {
    return (
      <ListSection title={title}>
        <Text textRole="body" className="px-4 py-3 text-foreground-muted">
          {gt`No address to share. Connect to the commons through an address that others can reach, then make a new link.`}
        </Text>
      </ListSection>
    );
  }
  const url = sharedPairingUrl(memberPairingUrl(endpoint.httpBaseUrl, link.token));
  return (
    <>
      {props.hidesCode ? null : (
        <View className="items-center">
          <PairingQrCode url={url} />
        </View>
      )}
      <ListSection
        title={title}
        footer={
          ownSignIn
            ? m(SIGN_IN_WITH_INVITED_EMAIL)
            : isSignInLink(link.token)
              ? gt`Sign in with the invited email or public key.`
              : props.isMine
                ? gt`Works once, for one device.`
                : gt`It pairs one device, once. Send it to that person only.`
        }
      >
        <SendLinkRows url={url} copyLabel={gt`Copy invitation link`} />
        {endpoints.length > 1 ? (
          <SettingsSelectRow
            label={gt`Address`}
            value={endpoint.label}
            actions={endpoints.map((candidate) => ({
              id: candidate.id,
              title: candidate.label,
              subtitle: candidate.httpBaseUrl,
              state: candidate.id === endpoint.id ? ("on" as const) : ("off" as const),
            }))}
            onSelect={setEndpointId}
          />
        ) : null}
      </ListSection>
    </>
  );
}

export function useCommons(environmentId: EnvironmentId) {
  const people = useMultiplayer(environmentId)?.people ?? null;
  const { presentation } = useEnvironmentPresentation(environmentId);
  return {
    people,
    label: presentation?.entry.target.label ?? "",
    connected: presentation?.connection.phase === "connected",
  };
}
