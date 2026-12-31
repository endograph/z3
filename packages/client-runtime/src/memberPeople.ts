import * as DateTime from "effect/DateTime";
import { msg, type M } from "gt-i18n";
import type { MemberLink } from "@t3tools/contracts/multiplayer";
import type {
  CommonsApp,
  Member,
  MemberId,
  MultiplayerAction,
  MultiplayerActionResult,
  MultiplayerPeople,
} from "@t3tools/contracts/multiplayer";
import { COMMONS_SIGN_IN_CODE } from "@t3tools/shared/remote";

/** Who the list of people shows. A removed person stays known only to give old messages a name. */
export const listedMembers = (people: MultiplayerPeople): ReadonlyArray<Member> =>
  people.members.filter((member) => !member.removed);

/** What this person may do with someone in the list of people. The server decides again. */
export function memberActions(people: MultiplayerPeople, member: Member) {
  const isMe = member.id === people.me;
  return {
    isMe,
    /** Only the owner has a name to change here; they chose everyone else's. */
    canRename: isMe && people.canManage,
    canLinkDevice: isMe || people.canManage,
    canRemove: people.canManage && !isMe,
    removableKeys: member.removableKeys ?? [],
  };
}

/** A link just made for someone. It holds a secret, so it is only for the screen that made it. */
export interface NewMemberLink {
  readonly name: string;
  readonly token: string;
  readonly memberId?: MemberId;
  /** Of a new person, whose ID is not in the answer that has their link. */
  readonly email?: string;
  /** How many devices they had, which one more tells apart from. */
  readonly devices: number;
}

/** Names repeat, so they only count where nothing better tells people apart. */
function devicesOf(people: MultiplayerPeople, who: Omit<NewMemberLink, "token" | "devices">) {
  const count = (isThem: (member: Member) => boolean) =>
    people.members.reduce((sum, member) => sum + (isThem(member) ? member.devices : 0), 0);
  if (who.memberId !== undefined) return count(({ id }) => id === who.memberId);
  return count(({ name }) => name === who.name);
}

/** Null when the server's answer has no link to send. */
export function newMemberLink(
  people: MultiplayerPeople,
  name: string,
  action: MultiplayerAction,
  result: MultiplayerActionResult,
): NewMemberLink | null {
  const token =
    result.token ?? (action.type === "member.invite" ? COMMONS_SIGN_IN_CODE : undefined);
  if (token === undefined) return null;
  const who = {
    name,
    ...(action.type === "device.link" ? { memberId: action.memberId ?? people.me } : {}),
    ...(action.type === "member.invite" && action.email !== null ? { email: action.email } : {}),
  };
  return { ...who, token, devices: devicesOf(people, who) };
}

/**
 * A one-time link is used when that person has one more device. The one that only opens sign-in is
 * the same for everyone and never is.
 */
export function isMemberLinkUsed(people: MultiplayerPeople, link: NewMemberLink) {
  if (isSignInLink(link.token)) return false;
  // Someone new starts without devices. Older servers send no emails with members.
  const invited = listedMembers(people).find(
    ({ email }) => email !== undefined && email === link.email,
  );
  return invited ? invited.devices > 0 : devicesOf(people, link) > link.devices;
}

/** Whether a link only opens sign-in, and the invited email or key is what lets someone in. */
export const isSignInLink = (token: string) => token === "" || token.startsWith("z3m_");

/** `ownSignIn`: in a commons with its own sign-in service, where a link adds no devices. */
export function memberLinkDescription(
  link: Pick<MemberLink, "access" | "enrollDevices">,
  m: M,
  ownSignIn = false,
) {
  const levels = {
    "approval-required": msg("Supervised"),
    "full-access": msg("Full access"),
    "read-only": msg("Read only"),
    "auto-accept-edits": msg("Auto-accept edits"),
    auto: msg("Auto"),
  };
  if (ownSignIn) return m(levels[link.access]);
  return [
    m(levels[link.access]),
    m(link.enrollDevices ? msg("Adds devices automatically") : msg("Automatic enrollment off")),
  ].join(" · ");
}

/** An outside app the owner let in, which reads along as itself. */
export const commonsAppDescription = (
  app: Pick<CommonsApp, "canComment" | "connectedAt">,
  m: M,
) => {
  const date = DateTime.toDateUtc(DateTime.makeUnsafe(app.connectedAt)).toLocaleString();
  return m(
    app.canComment
      ? msg`Can read every thread and comment · connected ${{ date }}`
      : msg`Can read every thread · connected ${{ date }}`,
  );
};
export const disconnectAppWarning = msg(
  "It can no longer read or comment here. What it already read or repeated elsewhere stays there. Its comments stay too, but agents are not told any they have not read yet.",
);
export const deviceSignOutWarning = msg(
  "If this device is lost, sign it out of your linked computers first or it may join again.",
);
export const unlinkWarning = msg("Devices that already joined stay signed in.");
export const unsupportedEnrollment = msg(
  "Joined on this device. Update the commons to add other devices automatically.",
);
export const deviceActivity = (device: NonNullable<MultiplayerPeople["devices"]>[number], m: M) =>
  device.current
    ? m(msg("This device"))
    : device.connected
      ? m(msg("Connected"))
      : DateTime.toDateUtc(DateTime.makeUnsafe(device.lastSeen)).toLocaleString();

export function peerNoticeMessage(row: { label: string; source: string; status: string }, m: M) {
  const { label, source } = row;
  if (row.status === "added") return m(msg`Added ${{ label }} through ${{ source }}`);
  if (row.status === "failed") return m(msg`Could not add ${{ label }} through ${{ source }}`);
  return m(msg`Add ${{ label }} again through ${{ source }}`);
}
