/** What the Share window of a commons shares between the apps: reading pasted emails and adding people. */
import {
  type Member,
  type MultiplayerAction,
  type MultiplayerActionResult,
  type MultiplayerPeople,
  OWNER_MEMBER_ID,
  type ThreadInviteContact,
} from "@t3tools/contracts/multiplayer";
import { type M, msg, part, plural } from "gt-i18n";

import { memberInvitation } from "./memberEnrollment.ts";
import { listedMembers, newMemberLink, type NewMemberLink } from "./memberPeople.ts";

export const MEMBER_NAME_MAX_LENGTH = 40;

/** Someone about to be added. */
export interface Invitee {
  readonly email: string;
  /** As edited. An empty one means `suggestedName`. */
  readonly name: string;
  readonly suggestedName: string;
  /** Why adding them failed. */
  readonly problem?: string;
}

export interface InviteDraft {
  /** Still in the field: what is being typed, or what is no email address. */
  readonly text: string;
  readonly people: ReadonlyArray<Invitee>;
  /** Left out, because they are here already. */
  readonly here: ReadonlyArray<string>;
  readonly invalid: ReadonlyArray<string>;
  /** Public keys, separated by commas. They belong to the first person. */
  readonly keys: string;
}

export const NO_INVITES: InviteDraft = { text: "", people: [], here: [], invalid: [], keys: "" };

/** The emails this app knows. Only the owner gets any. */
export interface KnownEmails {
  readonly here: ReadonlySet<string>;
  readonly names: ReadonlyMap<string, string>;
}

export const knownEmails = (
  people: MultiplayerPeople,
  contacts: ReadonlyArray<ThreadInviteContact> = [],
): KnownEmails => {
  const members = listedMembers(people);
  const emails = members.flatMap(({ email }) => email ?? []);
  // Older servers send no emails with members, and lock out someone who is added twice.
  const memberNames = new Set(emails.length > 0 ? [] : members.map(({ name }) => name));
  const byName = contacts.filter(({ name }) => memberNames.has(name)).map(({ email }) => email);
  return {
    here: new Set([...emails, ...byName]),
    names: new Map(contacts.map(({ email, name }) => [email, name])),
  };
};

// Stricter than the server, which takes any `a@b`: a list with a typo should say so.
const EMAIL = /^[^@\s<>()",;:]+@(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]{2,}$/u;
const EMAIL_MAX_LENGTH = 254;

const words = (text: string) => text.split(/\s+/u).filter(Boolean);
const cutName = (name: string) =>
  name
    .slice(0, MEMBER_NAME_MAX_LENGTH)
    .replace(/[\uD800-\uDBFF]$/u, "")
    .trim();

/** `jo.lee+work@example.com` is probably Jo Lee. */
export function suggestName(email: string): string {
  const local = email.slice(0, email.lastIndexOf("@"));
  const named = local
    .split("+")[0]!
    .split(/[._-]+/u)
    .filter((word) => /\p{L}/u.test(word))
    .map((word) => word[0]!.toUpperCase() + word.slice(1));
  return cutName(named.join(" ")) || cutName(local);
}

/** Every address in `text`, with the name in front of a `<address>`, and what is neither. */
function readAddresses(text: string) {
  const found: { email: string; name: string }[] = [];
  const invalid: string[] = [];
  const read = (address: string, name = "") => {
    const email = address.replace(/^'|'$/gu, "").toLowerCase();
    if (email.length <= EMAIL_MAX_LENGTH && EMAIL.test(email)) found.push({ email, name });
    else invalid.push(name ? `${name} <${address}>` : address);
  };
  // A comma inside quotes belongs to a name, as in "Lee, Jo" <jo@example.com>.
  for (const entry of text.match(/(?:"[^"\n]*"|[^",;\n])+/gu) ?? []) {
    const pieces = entry.replaceAll('"', "").split(/<([^<>]*)>/u);
    for (let at = 0; at < pieces.length; at += 2) {
      const before = words(pieces[at]!);
      const address = pieces[at + 1]?.trim();
      const nameStart =
        address === undefined
          ? before.length
          : before.findLastIndex((word) => word.includes("@")) + 1;
      for (const word of before.slice(0, nameStart)) read(word);
      if (address === undefined) continue;
      read(address, before.slice(nameStart).join(" "));
    }
  }
  return { found, invalid };
}

/** Moves the addresses in `text` to the people to add. What is no address stays in the field. */
export function settleInvites(draft: InviteDraft, text: string, known: KnownEmails): InviteDraft {
  const { found, invalid } = readAddresses(text);
  const people = new Map(draft.people.map((person) => [person.email, person]));
  const here = new Set(draft.here);
  for (const { email, name } of found) {
    if (known.here.has(email)) here.add(email);
    else if (!people.has(email)) {
      const suggestedName = cutName(name) || known.names.get(email) || suggestName(email);
      people.set(email, { email, name: suggestedName, suggestedName });
    }
  }
  return {
    text: invalid.join(", "),
    people: [...people.values()],
    here: [...here],
    invalid,
    keys: draft.keys,
  };
}

const isAddress = (text: string) => EMAIL.test(text.trim().toLowerCase());

/** The field after typing or pasting: a typed address counts once something ends it. */
export function typeInvites(draft: InviteDraft, text: string, known: KnownEmails): InviteDraft {
  // A field may repeat what it was just given, which must not take back a note about it.
  if (text === draft.text) return draft;
  const typed = text.length - draft.text.length;
  const isEnded =
    typed > 0 &&
    text.includes("@") &&
    text.lastIndexOf("<") <= text.lastIndexOf(">") &&
    (/[\s,;>]$/u.test(text) ||
      (typed > 1 && (/[\s,;]/u.test(text.trim()) || (draft.text === "" && isAddress(text)))));
  if (isEnded) return settleInvites(draft, text, known);
  return { ...draft, text, invalid: [], here: draft.people.length === 0 ? [] : draft.here };
}

/**
 * What a press on the add button does: reads the rest of the field first, and is `ready` once
 * everyone it would add was on screen, so that their names could be checked.
 */
export function confirmInvites(draft: InviteDraft, known: KnownEmails) {
  const next = settleInvites(draft, draft.text, known);
  return {
    draft: next,
    ready:
      next.people.length > 0 && next.people.length === draft.people.length && !hasKeysForOne(next),
  };
}

export const renameInvitee = (draft: InviteDraft, email: string, name: string): InviteDraft => ({
  ...draft,
  people: draft.people.map((person) => (person.email === email ? { ...person, name } : person)),
});

export const dropInvitee = (draft: InviteDraft, email: string): InviteDraft => ({
  ...draft,
  people: draft.people.filter((person) => person.email !== email),
  // Nobody else may end up needing this person's keys.
  keys: draft.people[0]?.email === email ? "" : draft.keys,
});

/** Keys were entered for one person, and now there are more to add. */
export const hasKeysForOne = (draft: InviteDraft) =>
  draft.keys.trim() !== "" && draft.people.length > 1;

export const KEYS_FOR_ONE = msg(
  "Public keys are for one person. Clear them, or add the others afterwards.",
);

export const hasInvites = (draft: InviteDraft) =>
  draft.text.trim() !== "" || draft.people.length > 0;

/** What to ask of each person besides their email. */
export interface InviteRequirements {
  /** Public keys, separated by commas. Only for one person. */
  readonly keys: string;
  readonly oneTimeLink: boolean;
}

export interface AddedPeople {
  readonly names: ReadonlyArray<string>;
  readonly byEmail: boolean;
  /** Only those that hold a secret. Everyone else uses the commons's own link. */
  readonly links: ReadonlyArray<NewMemberLink>;
  readonly failed: ReadonlyArray<Invitee>;
}

/** Null when an answer has no result, with why it was refused. */
export type RunInvite = (
  action: MultiplayerAction,
) => Promise<MultiplayerActionResult | { readonly refused: string }>;

/** Adds one person after another. The ones that fail come back with the reason. */
export async function addPeople(
  invitees: ReadonlyArray<Invitee>,
  requirements: InviteRequirements,
  people: MultiplayerPeople,
  run: RunInvite,
  m: M,
): Promise<AddedPeople> {
  const names: string[] = [];
  const links: NewMemberLink[] = [];
  const failed: Invitee[] = [];
  for (const invitee of invitees) {
    const name = cutName(invitee.name.trim()) || invitee.suggestedName;
    const action = memberInvitation(
      name,
      invitee.email,
      requirements.keys,
      requirements.oneTimeLink,
    );
    const result = action === null ? { refused: m(CHECK_KEYS) } : await run(action);
    if ("refused" in result) {
      failed.push({ ...invitee, problem: result.refused });
      continue;
    }
    names.push(name);
    const link = newMemberLink(people, name, action!, result);
    if (link !== null && result.token !== undefined) links.push(link);
  }
  return { names, byEmail: invitees.some(({ email }) => email !== ""), links, failed };
}

/** The field after adding: only who is still missing. */
export const afterAdding = (draft: InviteDraft, added: AddedPeople): InviteDraft => ({
  ...NO_INVITES,
  text: draft.text,
  invalid: draft.invalid,
  people: added.failed,
  keys: added.failed.length > 0 ? draft.keys : "",
});

const CHECK_KEYS = msg("Check the public keys.");

export const addPeopleLabel = (count: number, m: M) =>
  m(msg`${plural({ count }, { one: "Add person", other: part`Add ${{ count }} people` })}`);

export const alreadyHere = (emails: ReadonlyArray<string>, m: M) =>
  m(
    msg`${plural(
      { count: emails.length },
      {
        one: part`${{ emails: emails.join(", ") }} is already here, so it was left out.`,
        other: part`${{ emails: emails.join(", ") }} are already here, so they were left out.`,
      },
    )}`,
  );

export const notAnEmail = (texts: ReadonlyArray<string>, m: M) =>
  m(
    msg`${plural(
      { count: texts.length },
      {
        one: part`Not an email address: ${{ texts: texts.join(", ") }}`,
        other: part`Not email addresses: ${{ texts: texts.join(", ") }}`,
      },
    )}`,
  );

/** Whether those just added get in through the commons's own link, which nobody sends them. */
export const needsJoinLink = (added: AddedPeople | null): boolean =>
  added !== null && added.links.length === 0;

/** Said after adding people, above or beside the link to send. */
export function addedPeople({ names, links }: AddedPeople, m: M) {
  const added = m(
    msg`${plural(
      { count: names.length },
      {
        one: part`Added ${{ name: names[0] ?? "" }}.`,
        other: part`Added ${{ count: names.length }} people.`,
      },
    )}`,
  );
  // One link says itself whose it is.
  if (links.length === 1) return added;
  const next =
    links.length === 0
      ? msg("Z3 doesn’t email them, so send them the join link.")
      : msg("Send each person their own link.");
  return `${added} ${m(next)}`;
}

export const NO_EMAIL_INVITES = msg("Inviting by email is not set up on this machine.");

/** For the owner, when the server was never told its own address. */
export const EMAIL_NEEDS_ADDRESS = msg(
  "Email invitations need the address people open. Start the server with --public-url https://commons.example.com, or set T3CODE_PUBLIC_URL, using your own address. If it has none, use none as the address.",
);

/** For the owner, once people are added by email. */
export const SIGN_IN_LIST_NOTE = msg(
  "Sign-in codes only reach emails on the list of this commons’s sign-in service.",
);

/** Who the commons's own link lets in. */
export const whoCanJoin = (canManage: boolean, byEmail: boolean) =>
  byEmail
    ? canManage
      ? msg("Only people you add. They sign in with their email, so this link is safe to post.")
      : msg(
          "Only people the owner adds. They sign in with their email, so this link is safe to post.",
        )
    : canManage
      ? msg(
          "Only people you add. This link lets in those you added by public key. Everyone else needs a link of their own.",
        )
      : msg(
          "Only people the owner adds. This link lets in those added by public key. Everyone else needs a link from the owner.",
        );

export function memberStatus(member: Pick<Member, "id" | "devices">, m: M): string {
  if (member.id === OWNER_MEMBER_ID) return m(msg({ context: "of a commons" })`Owner`);
  if (member.devices === 0) return m(msg("Not connected yet"));
  return m(
    msg`${plural(
      { count: member.devices },
      {
        one: part`${{ count: member.devices }} device`,
        other: part`${{ count: member.devices }} devices`,
      },
    )}`,
  );
}
