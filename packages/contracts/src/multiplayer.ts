import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { AuthMcpClientAccess } from "./auth.ts";
import {
  AuthSessionId,
  EnvironmentId,
  ForwardCompatibleArray,
  ForwardCompatibleUnion,
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** One membership in one environment. It also names the folder that is the person's home there. */
export const MemberId = TrimmedNonEmptyString.pipe(Schema.brand("MemberId"));
export type MemberId = typeof MemberId.Type;

/** The owner's membership in this environment. */
export const OWNER_MEMBER_ID = MemberId.make("owner");

export const MemberName = TrimmedNonEmptyString.check(Schema.isMaxLength(40));

export const Member = Schema.Struct({
  id: MemberId,
  name: MemberName,
  /** A removed member stays listed so their messages keep a name. */
  removed: Schema.Boolean,
  /** None for someone who has not used their link yet. */
  devices: NonNegativeInt,
});
export type Member = typeof Member.Type;

/** Whose thread it is. Its agent works with that person's logins. */
export const MemberThread = Schema.Struct({ threadId: ThreadId, memberId: MemberId });
export type MemberThread = typeof MemberThread.Type;

/** What a link from someone's own environment may do here; never everything that person may. */
export const MemberLinkAccess = AuthMcpClientAccess.pick([
  "read-only",
  "approval-required",
  "auto-accept-edits",
  "auto",
]);
export type MemberLinkAccess = typeof MemberLinkAccess.Type;

/** A live link from one of the caller's own environments. Its agents work here as the caller. */
export const MemberLink = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  access: MemberLinkAccess,
  /** The linking side lists the same one for its link. */
  sessionId: AuthSessionId,
});
export type MemberLink = typeof MemberLink.Type;

export const ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH = 8_000;
const EnvironmentInstructions = Schema.String.check(
  Schema.isMaxLength(ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH),
);

/**
 * Apps and servers of different releases talk to each other. What this list already has must keep
 * its name and form; anything added needs a default here, for servers that do not send it.
 */
const People = Schema.Struct({
  /** False in a personal environment, where the rest is empty. */
  shared: Schema.Boolean,
  me: MemberId,
  /** Whether this session may add and remove people. */
  canManage: Schema.Boolean,
  members: Schema.Array(Member),
  /** What the owner asks of every agent here. Guidance, not a restriction. */
  instructions: EnvironmentInstructions.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  /** Why nobody's work can start, until the owner fixes the machine and starts T3 Code again. */
  problem: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** Only the caller's own. */
  links: ForwardCompatibleArray(MemberLink).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});

/** The first event is a snapshot; threads then arrive one by one. */
export const MultiplayerEvent = ForwardCompatibleUnion(
  [
    Schema.Struct({
      type: Schema.Literal("snapshot"),
      people: People,
      threads: Schema.Array(MemberThread),
    }),
    Schema.Struct({ type: Schema.Literal("people"), people: People }),
    Schema.Struct({ type: Schema.Literal("thread"), thread: MemberThread }),
  ],
  "type",
);
export type MultiplayerEvent = typeof MultiplayerEvent.Type;
export type MultiplayerPeople = typeof People.Type;

export const MultiplayerAction = Schema.Union([
  /** What the owner is called here. */
  Schema.Struct({ type: Schema.Literal("name.set"), name: MemberName }),
  Schema.Struct({ type: Schema.Literal("instructions.set"), text: EnvironmentInstructions }),
  /** Adds a person and answers with the link that pairs their first device. */
  Schema.Struct({ type: Schema.Literal("member.add"), name: MemberName }),
  /** Links another device to `memberId`; without one, to the caller. */
  Schema.Struct({ type: Schema.Literal("device.link"), memberId: Schema.optional(MemberId) }),
  /**
   * A one-time code with which the caller's own environment links here, so its agents can start
   * work here as the caller. The id only tells their links apart; it grants nothing.
   */
  Schema.Struct({
    type: Schema.Literal("link.begin"),
    environmentId: EnvironmentId,
    label: Schema.String.check(Schema.isMaxLength(120)),
    access: MemberLinkAccess,
  }),
  Schema.Struct({ type: Schema.Literal("member.remove"), memberId: MemberId }),
  /**
   * Gives the caller a thread of their own in this one's checkout, and has the two follow each
   * other. One they already have there is opened instead.
   */
  Schema.Struct({ type: Schema.Literal("thread.join"), threadId: ThreadId }),
]);
export type MultiplayerAction = typeof MultiplayerAction.Type;

export const MultiplayerActionResult = Schema.Struct({
  /** One-time pairing token of a new person's or device's link, or a code to link with. */
  token: Schema.optional(TrimmedNonEmptyString),
  expiresAt: Schema.optional(IsoDateTime),
  threadId: Schema.optional(ThreadId),
});
export type MultiplayerActionResult = typeof MultiplayerActionResult.Type;

export class MultiplayerError extends Schema.TaggedError<MultiplayerError>()("MultiplayerError", {
  detail: TrimmedNonEmptyString,
}) {
  override get message(): string {
    return this.detail;
  }
}
