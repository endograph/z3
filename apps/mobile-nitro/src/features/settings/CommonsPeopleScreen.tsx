import { useAtomValue } from "@effect/atom-react";
import {
  isMemberLinkUsed,
  listedMembers,
  memberActions,
  newMemberLink,
  type NewMemberLink,
} from "@t3tools/client-runtime/member-people";
import {
  ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH,
  type Member,
  type MultiplayerAction,
} from "@t3tools/contracts/multiplayer";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { memberIdentity } from "../../connection/memberDevice.ts";
import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes, SettingsRoutes } from "../../routes.ts";
import { multiplayerEnvironment } from "../../state/multiplayer.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { alert, copyText, showAlert } from "../../ui/uikit.ts";
import { MemberLink } from "../multiplayer/ShareCommonsScreen.tsx";
import { runMultiplayerAction } from "../multiplayer/useMultiplayerAction.ts";
import { FieldRow, Note, SettingsPage } from "./controls.tsx";

export function CommonsPeopleScreen() {
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes & DetailRoutes>>();
  const { environmentId } = useRoute().params as SettingsRoutes["CommonsPeople"];
  const m = useMessages();
  const people = useAtomValue(multiplayerEnvironment.stateAtom(environmentId))?.people;
  const connected =
    useAtomValue(environmentPresentations.presentationAtom(environmentId))?.connection.phase ===
    "connected";
  const [link, setLink] = useState<NewMemberLink | null>(null);
  const [page, setPage] = useState<"instructions" | Member | null>(null);
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);
  const unavailable = busy || !connected;
  const close = () => {
    setPage(null);
    setLink(null);
    setName("");
  };
  if (!people?.shared) return <Note>{m(msg("Connect to a commons to see its people."))}</Note>;
  const members = listedMembers(people);
  const person =
    typeof page === "object" && page ? members.find((p) => p.id === page.id) : undefined;
  const controls = person && memberActions(people, person);
  const run = async (action: MultiplayerAction, forName?: string) => {
    if (unavailable) return;
    setBusy(true);
    const result = await runMultiplayerAction(environmentId, action);
    setBusy(false);
    if (!result) return;
    const next = forName ? newMemberLink(people, forName, action, result) : null;
    if (next) setLink(next);
    else close();
  };
  const confirm = async (title: string, message: string, action: MultiplayerAction) => {
    if (
      (await showAlert(title, message, [
        { title: m(msg("Cancel")), style: "cancel" },
        { title: m(msg("Remove")), style: "destructive" },
      ])) === 1
    )
      await run(action);
  };
  const nameField = (
    <FieldRow label={m(msg("Name"))} defaultValue={name} disabled={busy} onChange={setName} />
  );
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        title={{
          text:
            link?.name ??
            person?.name ??
            m(page === "instructions" ? msg("Instructions for agents here") : msg("People")),
        }}
      />
      <SettingsPage key={link ? "link" : (person?.id ?? String(page))}>
        {link ? (
          isMemberLinkUsed(people, link) ? (
            <Note>{m(msg`${{ name: link.name }} is in. The link no longer works.`)}</Note>
          ) : (
            <MemberLink environmentId={environmentId} link={link} />
          )
        ) : page === "instructions" && people.canManage ? (
          <>
            <Note>
              {m(
                msg`This text is injected into every agent session in this commons, just like an ${{ file: "AGENTS.md" }} file. It guides agents and does not restrict them.`,
              )}
            </Note>
            <FieldRow
              multiline
              defaultValue={instructions}
              placeholder={m(msg("For example: ask before changing the database schema."))}
              onChange={setInstructions}
            />
            <Button
              label={m(msg("Save"))}
              disabled={
                unavailable ||
                instructions.length > ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH ||
                instructions.trim() === people.instructions
              }
              onPress={() => void run({ type: "instructions.set", text: instructions })}
            />
          </>
        ) : person && controls ? (
          <>
            {controls.canRename ? (
              <GroupedSection>
                {nameField}
                <GroupedRow
                  title={m(msg("Change name"))}
                  disabled={
                    unavailable ||
                    !name.trim() ||
                    name.trim().length > 40 ||
                    name.trim() === person.name
                  }
                  onPress={() => void run({ type: "name.set", name: name.trim() })}
                />
              </GroupedSection>
            ) : null}
            {controls.canLinkDevice ? (
              <GroupedSection
                footer={m(
                  controls.isMe
                    ? msg(
                        "Only for your own devices: whoever uses this link acts as you here. To let someone else in, add them under People.",
                      )
                    : msg("A new link replaces the one they have not used."),
                )}
              >
                <GroupedRow
                  icon="link"
                  title={m(person.devices ? msg("Add a device") : msg("New link"))}
                  disabled={unavailable}
                  onPress={() =>
                    void run({ type: "device.link", memberId: person.id }, person.name)
                  }
                />
              </GroupedSection>
            ) : null}
            {controls.removableKeys.map((keyId) => (
              <GroupedSection key={keyId}>
                <GroupedRow
                  title={m(msg("Remove key"))}
                  subtitle={keyId}
                  disabled={unavailable}
                  onPress={() =>
                    void confirm(m(msg("Remove this key and sign out its devices?")), keyId, {
                      type: "member.key.remove",
                      memberId: person.id,
                      keyId,
                    })
                  }
                />
              </GroupedSection>
            ))}
            {controls.canRemove ? (
              <GroupedSection>
                <GroupedRow
                  title={m(msg("Remove from the commons"))}
                  disabled={unavailable}
                  onPress={() =>
                    void confirm(
                      m(msg`Remove ${{ name: person.name }}?`),
                      m(
                        msg(
                          "Their devices are signed out, their agents stop, and their coding agent accounts are signed out here. Their messages stay, and so do other logins they added.",
                        ),
                      ),
                      { type: "member.remove", memberId: person.id },
                    )
                  }
                />
              </GroupedSection>
            ) : null}
          </>
        ) : (
          <>
            <GroupedSection title={m(msg("People"))}>
              {members.map((member) => (
                <GroupedRow
                  key={member.id}
                  title={member.name}
                  chevron
                  onPress={() => {
                    setName(member.name);
                    setPage(member);
                  }}
                />
              ))}
              <GroupedRow
                title={m(msg({ context: "verb, lets people into a commons" })`Share`)}
                icon="person.badge.plus"
                disabled={unavailable}
                chevron
                onPress={() => navigation.push("ShareCommons", { environmentId })}
              />
            </GroupedSection>
            <GroupedSection>
              <GroupedRow
                title={m(msg("Instructions for agents here"))}
                subtitle={people.instructions || m(msg("None"))}
                subtitleLines={people.canManage ? 2 : 0}
                {...(people.canManage
                  ? {
                      chevron: true,
                      onPress: () => {
                        setInstructions(people.instructions);
                        setPage("instructions");
                      },
                    }
                  : {})}
              />
              <GroupedRow
                title={m(msg("Copy my public key"))}
                onPress={() =>
                  void memberIdentity()
                    .then((key) => copyText(key.id))
                    .catch(() => alert(m(msg("Could not load your public key.")), ""))
                }
              />
            </GroupedSection>
          </>
        )}
        {page || link ? (
          <Button
            label={m(link ? msg("Done") : msg("Cancel"))}
            disabled={busy}
            tone="secondary"
            onPress={close}
          />
        ) : null}
      </SettingsPage>
    </View>
  );
}
