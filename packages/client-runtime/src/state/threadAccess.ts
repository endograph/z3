import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGuestShare } from "@t3tools/contracts/guestShare";
import type { ThreadAccessEntry } from "@t3tools/contracts/multiplayer";

import type { MultiplayerState, ThreadAccess } from "./multiplayer.ts";

/** Someone other than the viewer who can open a thread, or a link that lets someone in. */
export interface ThreadPerson {
  readonly id: string;
  readonly kind: "member" | ThreadAccessEntry["kind"];
  readonly name: string;
  readonly email?: string;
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

export function threadPeople(input: {
  readonly threadId: ThreadId;
  /** Null outside a commons. */
  readonly commons: MultiplayerState | null;
  readonly access: ThreadAccess | null;
  readonly guestShare: ThreadGuestShare | null | undefined;
  readonly now: number;
}): ReadonlyArray<ThreadPerson> {
  const { commons, access, guestShare, now } = input;
  const isLive = (expiresAt: string | null) => expiresAt === null || Date.parse(expiresAt) > now;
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
    entry.threadId === input.threadId && isLive(entry.expiresAt)
      ? [
          {
            id: entry.id,
            kind: entry.kind,
            name: entry.name,
            ...(entry.email === undefined ? {} : { email: entry.email }),
            ...(entry.unverifiedName === undefined ? {} : { unverifiedName: entry.unverifiedName }),
            opened: entry.opened,
            expiresAt: entry.expiresAt,
            endedBy: "thread.access.remove",
          },
        ]
      : [],
  );
  const older: ThreadPerson[] =
    guestShare && isLive(guestShare.expiresAt)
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
export const openedCount = (people: ReadonlyArray<ThreadPerson>): number =>
  people.filter((person) => person.opened).length;

/** While true, opened or not, the thread's agent hears nothing from the threads it follows. */
export const hasLiveLink = (people: ReadonlyArray<ThreadPerson>): boolean =>
  people.some((person) => person.kind === "link");
