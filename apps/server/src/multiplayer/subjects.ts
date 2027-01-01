/** Whom a session or pairing code stands for, by its subject. */
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { isInvitedId } from "./threadInvites.ts";

const MEMBER_SUBJECT_PREFIX = "member:";

export const memberSubject = (id: MemberId) => `${MEMBER_SUBJECT_PREFIX}${id}`;
/** Work nobody can be named for. It is refused instead of guessed at. */
export const NOBODY = MemberId.make("nobody");

// Only environment sessions carry this grant. A guest share or a person's ID cannot select
// an account. Someone invited to single threads is nobody else here, and owns nothing. Ordinary
// paired devices and custom CLI subjects belong to the owner.
export const memberOfSession = ({ subject }: Pick<AuthenticatedSession, "subject">) =>
  subject.startsWith(MEMBER_SUBJECT_PREFIX)
    ? MemberId.make(subject.slice(MEMBER_SUBJECT_PREFIX.length))
    : isInvitedId(subject)
      ? MemberId.make(subject)
      : subject === "mcp-client"
        ? NOBODY
        : OWNER_MEMBER_ID;
