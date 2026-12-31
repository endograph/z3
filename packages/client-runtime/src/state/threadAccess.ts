import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGuestShare } from "@t3tools/contracts/guestShare";
import {
  type MemberId,
  type ThreadAccessEntry,
  ThreadInviteContact,
} from "@t3tools/contracts/multiplayer";
import type { ServerConfig } from "@t3tools/contracts/server";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type M, mSource, msg, part, plural } from "gt-i18n";

import type { SupervisorConnectionState } from "../connection/model.ts";
import { managedCapabilityDenial } from "../contractLabels.ts";
import type { MultiplayerState, ThreadAccess } from "./multiplayer.ts";
import type { EnvironmentThreadShell } from "./models.ts";

/** Someone other than the viewer who can open a thread, or a link that lets someone in. */
export interface ThreadPerson {
  readonly id: string;
  readonly kind: "member" | ThreadAccessEntry["kind"];
  readonly name: string;
  readonly email?: string;
  /** Also someone in the commons, listed there too. */
  readonly memberId?: MemberId;
  /** What a guest typed. Nobody checked it, so show it as such. */
  readonly unverifiedName?: string;
  /** False until they signed in or opened their link. */
  readonly opened: boolean;
  readonly expiresAt: string | null;
  /**
   * How to end their access: `thread.access.remove` with `id`, or closing the thread's `guestShare`,
   * which an older app made. A member goes from the People page.
   */
  readonly endedBy: "thread.access.remove" | "thread.guest-share.close" | null;
}

/** Whether an entry with this `expiresAt` still lets someone in. */
export const isAccessLive = (expiresAt: string | null, now: number): boolean =>
  expiresAt === null || Date.parse(expiresAt) > now;

export function threadPeople(input: {
  readonly threadId: ThreadId;
  /** Null outside a commons. */
  readonly commons: MultiplayerState | null;
  readonly access: ThreadAccess | null;
  readonly guestShare: ThreadGuestShare | null | undefined;
  readonly now: number;
}): ReadonlyArray<ThreadPerson> {
  const { commons, access, guestShare, now } = input;
  const members = (commons?.people.members ?? []).flatMap((member): ThreadPerson[] =>
    member.removed || member.id === commons?.people.me
      ? []
      : [
          {
            id: member.id,
            kind: "member",
            name: member.name,
            opened: member.devices > 0,
            expiresAt: null,
            endedBy: null,
          },
        ],
  );
  const entries = (access?.entries ?? []).flatMap((entry): ThreadPerson[] =>
    entry.threadId === input.threadId && isAccessLive(entry.expiresAt, now)
      ? [
          {
            id: entry.id,
            kind: entry.kind,
            name: entry.name,
            ...(entry.email === undefined ? {} : { email: entry.email }),
            ...(entry.memberId === undefined ? {} : { memberId: entry.memberId }),
            ...(entry.unverifiedName === undefined ? {} : { unverifiedName: entry.unverifiedName }),
            opened: entry.opened,
            expiresAt: entry.expiresAt,
            endedBy: "thread.access.remove",
          },
        ]
      : [],
  );
  const older: ThreadPerson[] =
    guestShare && isAccessLive(guestShare.expiresAt, now)
      ? [
          {
            id: guestShare.id,
            kind: "link",
            name: "anon",
            ...(guestShare.guestName === null ? {} : { unverifiedName: guestShare.guestName }),
            opened: guestShare.guestName !== null,
            expiresAt: guestShare.expiresAt,
            endedBy: "thread.guest-share.close",
          },
        ]
      : [];
  return [...members, ...entries, ...older];
}

/** How many people besides the viewer can open the thread now. */
export const openedCount = (people: ReadonlyArray<ThreadPerson>, me?: MemberId | null): number =>
  new Set(
    people.flatMap(({ id, kind, memberId, opened }) =>
      opened && (memberId === undefined || memberId !== me)
        ? [kind === "member" ? id : (memberId ?? `${kind}:${id}`)]
        : [],
    ),
  ).size;

/** While true, opened or not, the thread's agent hears nothing from the threads it follows. */
export const hasLiveLink = (people: ReadonlyArray<ThreadPerson>): boolean =>
  people.some((person) => person.kind === "link");

/** Read out before the title of a thread that others can read. */
export const SHARED_THREAD = msg({ context: "a thread other people can read" })`Shared`;

export const OTHERS_CAN_READ = msg("Others can read this thread");
export const OTHERS_WILL_READ = msg("Others can read this thread once you send");

/** Mobile thread headers narrower than this keep their room for the title. */
export const SHARED_MARK_MIN_WIDTH = 480;

export const SHARING = msg("Sharing");
export const INVITE_TO_COMMONS = msg("Invite to commons");
export const EMAIL_INVITES_UNAVAILABLE = msg("Inviting by email is not set up on this machine.");

export function composerSharingLabel(isShared: boolean, isDraft: boolean, m: M) {
  return isShared ? m(isDraft ? OTHERS_WILL_READ : OTHERS_CAN_READ) : null;
}

/** Existing access stays inspectable even when making new invitations is off. */
export function threadSharingSummary(
  canShare: boolean,
  people: ReadonlyArray<ThreadPerson>,
  commons: MultiplayerState | null,
  m: M,
) {
  if (!canShare && commons === null && people.length === 0) return null;
  const count = openedCount(people, commons?.people.me);
  const description =
    count === 0
      ? undefined
      : m(
          msg`${plural(
            { count },
            {
              one: part`${{ count }} other person can open this thread`,
              other: part`${{ count }} other people can open this thread`,
            },
          )}`,
        );
  return { count, description };
}

export function threadInviteOptions(access: ThreadAccess | null, commons: MultiplayerState | null) {
  // An older server lets this app make a link without saying so.
  const canShare = access?.canShare ?? commons === null;
  return {
    canShare,
    emailInvite: canShare && (access?.canInvite || commons === null) ? access : null,
    showEmailNote: canShare && access?.canInvite === false && commons !== null,
  };
}

/** What an invited person can do, said to the person who invites them. */
export const INVITED_CAN = msg(
  "People you invite can read everything in this thread, including command output. They can watch it or have a thread of their own follow it. They cannot send messages.",
);

export const LIVE_LINK_WARNING = msg(
  "While an anonymous link works, this thread’s agent hears nothing from threads it follows.",
);

export const FOLLOWS_WARNING = msg(
  "This thread follows others. Its agent’s replies may contain what it learned there.",
);

/** Whether someone can open the thread already, and for a link, for how much longer. */
export function threadPersonStatus(
  person: Pick<ThreadPerson, "opened" | "expiresAt">,
  now: number,
  m: M,
): string {
  const status = m(person.opened ? msg("Can open it") : msg("Not opened yet"));
  if (person.expiresAt === null) return status;
  const time = formatDuration(Date.parse(person.expiresAt) - now, m);
  return m(msg`${{ status }}, ${{ time }} left`);
}

/** Why nobody can make an anonymous link here, or null when that is not known to fail. */
export function anonymousLinkDenial(
  config: Pick<ServerConfig, "managedPolicy" | "settings"> | null | undefined,
  m: M = mSource,
): string | null {
  if (!config) return null;
  // Such links arrive through T3 Connect, so a policy that turns that off ends them too.
  const denial = managedCapabilityDenial(config.managedPolicy, "connect", m);
  if (denial !== undefined) return denial;
  return config.settings.guestSharingEnabled
    ? null
    : m(msg("Anonymous links are off. Turn on Guest links in Settings, under Labs."));
}

export interface CreatedThreadLink {
  readonly url: string;
  readonly recipient?: ThreadInviteContact;
  readonly isLocalOnly?: boolean;
}

// A second tap can arrive before either creation button renders disabled.
export function createThreadLinkRunner(setPending: (action: string | null) => void) {
  let busy = false;
  return async (action: string, create: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    setPending(action);
    try {
      await create();
    } finally {
      busy = false;
      setPending(null);
    }
  };
}

const SUGGESTED = 3;

export function suggestedInvitees(
  contacts: ReadonlyArray<ThreadInviteContact>,
  people: ReadonlyArray<ThreadPerson>,
  email: string,
) {
  const others = contacts.filter(
    (contact) => !people.some((person) => person.email === contact.email),
  );
  // The fields sit below these, so a short list stays put while someone types.
  if (others.length <= SUGGESTED) return others;
  return matchingContacts(others, email).slice(0, SUGGESTED);
}

/** People invited before whose name or email has what was typed, unless it is one of them already. */
export function matchingContacts(
  contacts: ReadonlyArray<ThreadInviteContact>,
  typed: string,
): ReadonlyArray<ThreadInviteContact> {
  const text = typed.trim().toLowerCase();
  if (contacts.some(({ email }) => email === text)) return [];
  return contacts
    .filter(({ name, email }) => email.includes(text) || name.toLowerCase().includes(text))
    .slice(0, 6);
}

/** Whether what someone was invited to has ended, rather than being out of reach for now. */
export const hasAccessEnded = (
  invitedThreads: ReadonlyArray<ThreadId> | null,
  { lastFailure, phase }: Pick<SupervisorConnectionState, "lastFailure" | "phase">,
): boolean =>
  invitedThreads !== null &&
  phase === "blocked" &&
  lastFailure?.reason === "authentication" &&
  lastFailure.failureCause !== "email_required" &&
  lastFailure.failureCause !== "sign_in_required";

export const ACCESS_ENDED = msg("Your access has ended");
export const ACCESS_ENDED_DETAIL = msg(
  "What was shared with you here is no longer open to you. Ask for a new invitation.",
);

const decodeContact = Schema.decodeUnknownOption(ThreadInviteContact);

/** Whom a form names, or null while the name or the email is not one. */
export const typedContact = (name: string, email: string): ThreadInviteContact | null =>
  Option.getOrNull(decodeContact({ name: name.trim(), email: email.trim().toLowerCase() }));

/** The threads of environments where this person has nothing but invitations, newest first. */
export const sharedWithMe = <
  Thread extends Pick<
    EnvironmentThreadShell,
    "environmentId" | "archivedAt" | "createdAt" | "latestUserMessageAt"
  >,
>(
  threads: ReadonlyArray<Thread>,
  isInvitedTo: (environmentId: EnvironmentId) => boolean,
): ReadonlyArray<Thread> => {
  const at = (thread: Thread) => thread.latestUserMessageAt ?? thread.createdAt;
  return threads
    .filter((thread) => thread.archivedAt === null && isInvitedTo(thread.environmentId))
    .sort((left, right) => at(right).localeCompare(at(left)));
};
