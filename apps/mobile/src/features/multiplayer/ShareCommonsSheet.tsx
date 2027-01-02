import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  type AddedPeople,
  addedPeople,
  addPeople,
  addPeopleLabel,
  afterAdding,
  alreadyHere,
  SIGN_IN_LIST_NOTE,
  confirmInvites,
  dropInvitee,
  hasInvites,
  hasKeysForOne,
  type InviteDraft,
  type Invitee,
  KEYS_FOR_ONE,
  knownEmails,
  MEMBER_NAME_MAX_LENGTH,
  needsJoinLink,
  EMAIL_NEEDS_ADDRESS,
  NO_EMAIL_INVITES,
  NO_INVITES,
  notAnEmail,
  renameInvitee,
  typeInvites,
  whoCanJoin,
} from "@t3tools/client-runtime/commons-share";
import { COMMONS_INVITE_NOTE } from "@t3tools/client-runtime/member-join";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import {
  isMemberLinkUsed,
  listedMembers,
  type NewMemberLink,
} from "@t3tools/client-runtime/member-people";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MemberId, MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { useGT, useMessages } from "gt-react-native";
import { type ReactNode, useRef, useState } from "react";
import { Keyboard, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { createV5StackNavigator } from "../../native/createV5StackNavigator";
import { multiplayerEnvironment } from "../../state/threads";
import { readInviteAddress } from "../../state/threadSharing";
import { useSheetStackOptions } from "../layout/nested-stacks";
import { SendLinkRows, shareLink } from "../settings/access/PairingLinkDetails";
import { MemberLink, MemberRow, PersonDetails, useCommons } from "./CommonsPeople";
import { sharedPairingUrl } from "./pairingLinks";
import { LocalOnly } from "./ShareThreadSheet";
import { useMultiplayerAction, useOwnSignIn } from "./useMultiplayer";

type Commons = { readonly environmentId: EnvironmentId };
type CommonsRoutes = {
  Access: Commons;
  Add: Commons & { readonly withoutEmail: boolean };
  Person: Commons & { readonly memberId: MemberId };
};
type Page<Name extends keyof CommonsRoutes> = {
  readonly route: { readonly params: CommonsRoutes[Name] };
};
const Stack = createV5StackNavigator<CommonsRoutes>();
const useSteps = () => useNavigation<NativeStackNavigationProp<CommonsRoutes>>();

/** Who is in a commons, how to add people to it, and the link to send them. */
export function ShareCommonsSheet({ route }: StaticScreenProps<Commons>) {
  const options = useSheetStackOptions();
  return (
    <Stack.Navigator initialRouteName="Access" screenOptions={options}>
      <Stack.Screen
        name="Access"
        component={AccessPage}
        initialParams={route.params}
        options={{ headerBackVisible: false }}
      />
      <Stack.Screen name="Add" component={AddPage} />
      <Stack.Screen name="Person" component={PersonPage} />
    </Stack.Navigator>
  );
}

function CommonsSheet(props: { readonly header: ReactNode; readonly children: ReactNode }) {
  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-6 px-5 pt-2"
      header={props.header}
    >
      {props.children}
    </FitSheet>
  );
}

function NotConnected() {
  const gt = useGT();
  return (
    <Text className="px-2 text-base text-foreground-muted">
      {gt`Connect to a commons to see its people.`}
    </Text>
  );
}

function AccessPage({ route }: Page<"Access">) {
  const { environmentId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useSteps();
  const { people, label, connected } = useCommons(environmentId);
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const ownSignIn = useOwnSignIn(environmentId);
  const byEmail = access?.canInvite === true;
  const add = (withoutEmail: boolean) => navigation.push("Add", { environmentId, withoutEmail });
  return (
    <CommonsSheet
      header={
        <SheetHeader
          title={gt`Share ${{ environment: label }}`}
          onClose={() => navigation.goBack()}
        />
      }
    >
      {people === null ? (
        <NotConnected />
      ) : (
        <>
          {people.canManage ? (
            <ListSection
              separated
              problem={access?.emailOriginMissing ? m(EMAIL_NEEDS_ADDRESS) : undefined}
              {...(access === null || byEmail || access.emailOriginMissing
                ? {}
                : { footer: m(NO_EMAIL_INVITES) })}
            >
              {byEmail ? (
                <ListRow
                  icon="person.badge.plus"
                  label={gt`Add people by email`}
                  disabled={!connected}
                  onPress={() => add(false)}
                />
              ) : null}
              {ownSignIn ? null : (
                <ListRow
                  icon="link"
                  label={gt`Invite someone without an email`}
                  disabled={!connected}
                  onPress={() => add(true)}
                />
              )}
            </ListSection>
          ) : null}
          <CommonsLink environmentId={environmentId} people={people} byEmail={byEmail} />
          <ListSection separated title={gt`People with access`}>
            {listedMembers(people).map((member) => (
              <MemberRow
                key={member.id}
                people={people}
                member={member}
                onOpen={() => navigation.push("Person", { environmentId, memberId: member.id })}
              />
            ))}
          </ListSection>
        </>
      )}
    </CommonsSheet>
  );
}

function commonsJoinLink(environmentId: EnvironmentId) {
  const { url, isLocalOnly } = readInviteAddress(environmentId);
  return { url: sharedPairingUrl(memberPairingUrl(url, "")), isLocalOnly };
}

/** The commons's own link, which only opens sign-in, so it stays here after someone used it. */
function CommonsLink({
  environmentId,
  people,
  byEmail,
}: Commons & { readonly people: MultiplayerPeople; readonly byEmail: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const { url, isLocalOnly } = commonsJoinLink(environmentId);
  return (
    <>
      <ListSection
        separated
        title={gt`Who can join`}
        footer={m(whoCanJoin(people.canManage, byEmail))}
      >
        <SendLinkRows url={url} copyLabel={gt`Copy join link`} />
      </ListSection>
      {isLocalOnly ? <LocalOnly /> : null}
    </>
  );
}

function PersonPage({ route }: Page<"Person">) {
  const { environmentId, memberId } = route.params;
  const gt = useGT();
  const navigation = useSteps();
  const { people, connected } = useCommons(environmentId);
  const member = people && listedMembers(people).find(({ id }) => id === memberId);
  return (
    <CommonsSheet
      header={<AppBar title={member?.name ?? gt`Person`} onBack={() => navigation.goBack()} />}
    >
      {people === null ? (
        <NotConnected />
      ) : member ? (
        <PersonDetails
          environmentId={environmentId}
          people={people}
          member={member}
          connected={connected}
          onRemoved={() => {
            if (navigation.isFocused()) navigation.goBack();
          }}
        />
      ) : (
        <Text className="px-2 text-base text-foreground-muted">
          {gt`This person is no longer in the commons.`}
        </Text>
      )}
    </CommonsSheet>
  );
}

function AddPage({ route }: Page<"Add">) {
  const { environmentId, withoutEmail } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useSteps();
  const { people, connected } = useCommons(environmentId);
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const refusal = useRef("");
  const run = useMultiplayerAction(environmentId, (reason) => {
    refusal.current = reason;
  });
  const ownSignIn = useOwnSignIn(environmentId);
  const byEmail = !withoutEmail;
  const [draft, setDraft] = useState(NO_INVITES);
  const [name, setName] = useState("");
  const [oneTimeLink, setOneTimeLink] = useState(false);
  const [showsOptions, setShowsOptions] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<AddedPeople | null>(null);
  const [links, setLinks] = useState<ReadonlyArray<NewMemberLink>>([]);
  const [done, setDone] = useState(false);
  const [copied, setCopied] = useState(false);
  const back = () => navigation.goBack();
  if (people === null || !people.canManage) {
    return (
      <CommonsSheet header={<AppBar title={gt`Add people`} onBack={back} />}>
        {people === null ? (
          <NotConnected />
        ) : (
          <Text className="px-2 text-base text-foreground-muted">
            {gt`Only the owner can change this.`}
          </Text>
        )}
      </CommonsSheet>
    );
  }
  const known = knownEmails(people, access?.contacts);
  const enter = (next: InviteDraft) => {
    setDraft(next);
    setAdded(null);
  };
  const joinLink = commonsJoinLink(environmentId);
  const copyJoinLink = async () => {
    if (await tryCopyTextWithHaptic(joinLink.url, { target: "join link" })) setCopied(true);
  };
  const add = async (invitees: ReadonlyArray<Invitee>) => {
    Keyboard.dismiss();
    setAdding(true);
    const result = await addPeople(
      invitees,
      { keys: draft.keys, oneTimeLink: oneTimeLink || (!byEmail && draft.keys.trim() === "") },
      people,
      async (action) => (await run(action)) ?? { refused: refusal.current || gt`Try again.` },
      m,
    );
    setAdding(false);
    if (result.names.length > 0) setAdded(result);
    setLinks((before) => [...before, ...result.links]);
    // What failed would be lost with the page.
    if (result.failed.length > 0 && !navigation.isFocused()) {
      Dialog.alert(
        gt`That did not work`,
        result.failed
          .map((person) => `${person.email || person.name}: ${person.problem}`)
          .join("\n"),
      );
    }
    return result;
  };
  const submit = async () => {
    if (!byEmail) {
      const { failed } = await add([{ email: "", name, suggestedName: name }]);
      setProblem(failed[0]?.problem);
      setDone(failed.length === 0);
      return;
    }
    const next = confirmInvites(draft, known);
    setDraft(next.draft);
    if (!next.ready) return;
    const left = afterAdding(next.draft, await add(next.draft.people));
    setDraft(left);
    setDone(!hasInvites(left));
  };
  const isNext = byEmail && draft.people.length === 0;
  const count = byEmail ? draft.people.length : 1;
  const openLinks = links.filter((link) => !isMemberLinkUsed(people, link));
  const result = (
    <>
      {added === null ? null : (
        <View className="gap-2 px-2" accessibilityLiveRegion="polite">
          <Text className="text-xl font-t3-semibold text-foreground">{addedPeople(added, m)}</Text>
          {byEmail && !ownSignIn ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {m(SIGN_IN_LIST_NOTE)}
            </Text>
          ) : null}
        </View>
      )}
      {!done && added !== null && links.length === 0 ? (
        <CommonsLink environmentId={environmentId} people={people} byEmail={byEmail} />
      ) : null}
      {openLinks.map((link) => (
        <MemberLink
          key={link.token}
          environmentId={environmentId}
          link={link}
          hidesCode={openLinks.length > 1}
        />
      ))}
    </>
  );
  if (done) {
    return (
      <CommonsSheet key="result" header={<AppBar title={gt`Add people`} onBack={back} />}>
        {result}
        {/* Nobody hears that they were added until they get the link. */}
        {needsJoinLink(added) && links.length === 0 ? (
          <>
            {joinLink.isLocalOnly ? <LocalOnly /> : null}
            <View className="gap-2">
              <Button
                fullWidth
                tone={copied ? "secondary" : "primary"}
                label={copied ? gt`Copied` : gt`Copy join link`}
                onPress={() => void copyJoinLink()}
              />
              <Button
                fullWidth
                label={gt({ context: "verb, opens the system share sheet" })`Share link`}
                onPress={() => shareLink(joinLink.url)}
              />
              <Button
                fullWidth
                tone={copied ? "primary" : "text"}
                label={gt`Done`}
                onPress={back}
              />
            </View>
          </>
        ) : (
          <ListSection>
            <ListActionRow label={gt`Done`} onPress={back} />
          </ListSection>
        )}
      </CommonsSheet>
    );
  }
  const problems = [
    draft.invalid.length === 0 ? null : notAnEmail(draft.invalid, m),
    hasKeysForOne(draft) ? m(KEYS_FOR_ONE) : null,
  ];
  const noted = [
    draft.here.length === 0 ? null : alreadyHere(draft.here, m),
    gt`Paste one address or a whole list.`,
  ];
  return (
    <CommonsSheet
      header={
        <AppBar
          title={gt`Add people`}
          onBack={back}
          confirm={{
            label: isNext
              ? gt({ context: "button, goes to the next step" })`Next`
              : addPeopleLabel(count, m),
            forward: isNext,
            disabled:
              !connected ||
              (byEmail ? !hasInvites(draft) || hasKeysForOne(draft) : name.trim() === ""),
            loading: adding,
            onPress: () => void submit(),
          }}
        />
      }
    >
      {result}
      {byEmail ? (
        <ListSection
          problem={problems.filter(Boolean).join("\n")}
          footer={noted.filter(Boolean).join("\n")}
        >
          <ListInputRow
            accessibilityLabel={gt`Add people by email`}
            placeholder={gt`name@example.com`}
            keyboard="email"
            multiline
            autoFocus
            value={draft.text}
            onChangeText={(text) => enter(typeInvites(draft, text, known))}
            disabled={adding}
          />
        </ListSection>
      ) : (
        <ListSection problem={problem}>
          <ListInputRow
            label={gt`Name`}
            value={name}
            onChangeText={(next) => setName(next.slice(0, MEMBER_NAME_MAX_LENGTH))}
            autoFocus
            disabled={adding}
            returnKeyType="done"
          />
        </ListSection>
      )}
      {byEmail && draft.people.length > 0 ? (
        <ListSection separated title={gt`Check their names`}>
          {draft.people.map((person) => (
            <InviteeRow
              key={person.email}
              person={person}
              disabled={adding}
              onRename={(next) => setDraft(renameInvitee(draft, person.email, next))}
              onDrop={() => setDraft(dropInvitee(draft, person.email))}
            />
          ))}
        </ListSection>
      ) : null}
      <ListSection footer={m(COMMONS_INVITE_NOTE)}>
        {ownSignIn ? null : (
          <ListActionRow
            icon={showsOptions ? "chevron.up" : "chevron.down"}
            label={showsOptions ? gt`Less options` : gt`More options`}
            onPress={() => setShowsOptions(!showsOptions)}
          />
        )}
        {showsOptions && (count <= 1 || draft.keys !== "") ? (
          <ListInputRow
            label={gt`Public keys`}
            accessibilityLabel={gt`Allowed public keys, separated by commas`}
            placeholder={gt`Optional`}
            keyboard="verbatim"
            value={draft.keys}
            onChangeText={(keys) => setDraft({ ...draft, keys })}
            disabled={adding}
            returnKeyType="done"
          />
        ) : null}
        {showsOptions && (byEmail || draft.keys.trim() !== "") ? (
          <ListToggleRow
            label={gt`Also require a one-time invite link`}
            value={oneTimeLink}
            disabled={adding}
            onValueChange={setOneTimeLink}
          />
        ) : null}
      </ListSection>
    </CommonsSheet>
  );
}

function InviteeRow({
  person,
  disabled,
  onRename,
  onDrop,
}: {
  readonly person: Invitee;
  readonly disabled: boolean;
  readonly onRename: (name: string) => void;
  readonly onDrop: () => void;
}) {
  const gt = useGT();
  return (
    <View>
      <ListInputRow
        accessibilityLabel={gt`Name for ${{ email: person.email }}`}
        placeholder={person.suggestedName}
        value={person.name}
        onChangeText={(next) => onRename(next.slice(0, MEMBER_NAME_MAX_LENGTH))}
        disabled={disabled}
        returnKeyType="done"
        remove={{ label: gt`Leave out ${{ email: person.email }}`, onPress: onDrop }}
      />
      <Text textRole="footnote" className="-mt-2 px-4 pb-3 text-foreground-muted">
        {person.email}
      </Text>
      {person.problem === undefined ? null : (
        <Text
          textRole="footnote"
          accessibilityRole="alert"
          className="px-4 pb-3 text-danger-foreground"
        >
          {person.problem}
        </Text>
      )}
    </View>
  );
}
