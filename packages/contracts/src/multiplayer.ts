import * as Schema from "effect/Schema";

import { AuthMcpClientAccess } from "./auth.ts";
import {
  AuthSessionId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";

/**
 * Sharing an environment between people. A conversation is the ordinary thread its creator started
 * plus one linked ordinary thread for each other person who sent something in it.
 */
export const MemberId = TrimmedNonEmptyString.pipe(Schema.brand("MemberId"));
export type MemberId = typeof MemberId.Type;

/** The person who runs the environment. Every session that is not a member's is theirs. */
export const OWNER_MEMBER_ID = MemberId.make("owner");

export const MemberName = TrimmedNonEmptyString.check(Schema.isMaxLength(40));
/** A Linux login name, passed to sudo as an argument. */
export const LinuxUser = TrimmedNonEmptyString.check(Schema.isPattern(/^[a-z_][a-z0-9_-]{0,31}$/));

export const Member = Schema.Struct({
  id: MemberId,
  name: MemberName,
  osUser: LinuxUser,
  /** Why their work cannot start, until the host is fixed and checked again. */
  problem: Schema.NullOr(Schema.String),
  /** A removed member stays listed so their messages keep a name. */
  removed: Schema.Boolean,
  devices: NonNegativeInt,
});
export type Member = typeof Member.Type;

export const MemberInvite = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: MemberName,
  osUser: LinuxUser,
  requiresApproval: Schema.Boolean,
  expiresAt: IsoDateTime,
  /** Set once the link is opened and waits for the owner; both sides show the code. */
  claim: Schema.NullOr(Schema.Struct({ code: TrimmedNonEmptyString, device: Schema.String })),
});
export type MemberInvite = typeof MemberInvite.Type;

export const MemberThread = Schema.Struct({
  threadId: ThreadId,
  /** The thread the conversation started in. */
  conversationId: ThreadId,
  memberId: MemberId,
});
export type MemberThread = typeof MemberThread.Type;

export const Participation = Schema.Struct({
  conversationId: ThreadId,
  memberId: MemberId,
  joined: Schema.Boolean,
});
export type Participation = typeof Participation.Type;

/** A project action, or a command someone typed, that runs for everyone. */
export const SharedService = Schema.Struct({
  id: TrimmedNonEmptyString,
  projectId: ProjectId,
  /** Null for a typed command. */
  scriptId: Schema.NullOr(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  cwd: TrimmedNonEmptyString,
  status: Schema.Literals(["running", "exited"]),
  exitCode: Schema.NullOr(Schema.Int),
  startedBy: MemberId,
  startedAt: IsoDateTime,
});
export type SharedService = typeof SharedService.Type;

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

/** A Linux account and who had it last; null for shared services. Its files and logins outlive them. */
export const AssignedAccount = Schema.Struct({
  osUser: LinuxUser,
  name: Schema.NullOr(MemberName),
});
export type AssignedAccount = typeof AssignedAccount.Type;

const People = Schema.Struct({
  /** False in a personal environment, where the rest is empty. */
  shared: Schema.Boolean,
  me: MemberId,
  /** Whether this session may invite, approve and remove people. */
  canManage: Schema.Boolean,
  members: Schema.Array(Member),
  /** Only for sessions that can manage them. */
  invites: Schema.Array(MemberInvite),
  /** Every account ever used here, for the same sessions. */
  accounts: Schema.Array(AssignedAccount),
  servicesUser: Schema.NullOr(LinuxUser),
  services: Schema.Array(SharedService),
  /** What the owner asks of every agent here. Guidance, not a restriction. */
  instructions: EnvironmentInstructions,
  /** Why nobody's work can start, until the owner fixes the host and checks again. */
  problem: Schema.NullOr(Schema.String),
  /** Only the caller's own. */
  links: Schema.Array(MemberLink),
});

/** The first event is a snapshot; threads and participation then arrive one by one. */
export const MultiplayerEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    people: People,
    threads: Schema.Array(MemberThread),
    participation: Schema.Array(Participation),
  }),
  Schema.Struct({ type: Schema.Literal("people"), people: People }),
  Schema.Struct({ type: Schema.Literal("thread"), thread: MemberThread }),
  Schema.Struct({ type: Schema.Literal("participation"), participation: Participation }),
]);
export type MultiplayerEvent = typeof MultiplayerEvent.Type;
export type MultiplayerPeople = typeof People.Type;

/** Accounts the owner knowingly gives out again, with what their last holder left in them. */
const reuseAccounts = Schema.optional(Schema.Array(LinuxUser));

export const MultiplayerAction = Schema.Union([
  /** Turns sharing on, and later edits the owner's name and accounts and checks the host again. */
  Schema.Struct({
    type: Schema.Literal("share"),
    name: MemberName,
    osUser: LinuxUser,
    servicesUser: LinuxUser,
    reuseAccounts,
    /** Refuses an environment someone already works in, so it is not shared by mistake. */
    expectUnused: Schema.optional(Schema.Boolean),
  }),
  /** The pairing code an agent left for the machine that this card asks to share. */
  Schema.Struct({ type: Schema.Literal("host.open"), turnItemId: TurnItemId }),
  Schema.Struct({ type: Schema.Literal("instructions.set"), text: EnvironmentInstructions }),
  Schema.Struct({
    type: Schema.Literal("invite"),
    name: MemberName,
    osUser: LinuxUser,
    requiresApproval: Schema.Boolean,
    ttlMinutes: PositiveInt.check(Schema.isLessThanOrEqualTo(7 * 24 * 60)),
    reuseAccounts,
    /** Withdraws this earlier invitation, unless someone has opened it by now. */
    replaces: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({ type: Schema.Literal("invite.revoke"), inviteId: TrimmedNonEmptyString }),
  Schema.Struct({
    type: Schema.Literal("invite.answer"),
    inviteId: TrimmedNonEmptyString,
    approve: Schema.Boolean,
    /** The code the owner compared, so a stale card cannot approve another device. */
    code: TrimmedNonEmptyString,
  }),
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
  Schema.Struct({
    type: Schema.Literal("participation.set"),
    threadId: ThreadId,
    joined: Schema.Boolean,
  }),
  /** The caller's own thread in this conversation, for a personal terminal before any message. */
  Schema.Struct({ type: Schema.Literal("thread.own"), threadId: ThreadId }),
  /** Runs in the conversation's checkout, as the project's account. */
  Schema.Struct({
    type: Schema.Literal("service.start"),
    threadId: ThreadId,
    run: Schema.Union([
      Schema.Struct({ scriptId: TrimmedNonEmptyString }),
      Schema.Struct({ command: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)) }),
    ]),
  }),
  Schema.Struct({ type: Schema.Literal("service.stop"), serviceId: TrimmedNonEmptyString }),
  /** Runs an ended one again, in the folder it ran in. */
  Schema.Struct({ type: Schema.Literal("service.restart"), serviceId: TrimmedNonEmptyString }),
  /** Takes an ended one off the list. */
  Schema.Struct({ type: Schema.Literal("service.dismiss"), serviceId: TrimmedNonEmptyString }),
]);
export type MultiplayerAction = typeof MultiplayerAction.Type;

export const MultiplayerActionResult = Schema.Struct({
  /** One-time token of a new invitation or device link, for the page that redeems it. */
  token: Schema.optional(TrimmedNonEmptyString),
  expiresAt: Schema.optional(IsoDateTime),
  inviteId: Schema.optional(TrimmedNonEmptyString),
  threadId: Schema.optional(ThreadId),
  serviceId: Schema.optional(TrimmedNonEmptyString),
});
export type MultiplayerActionResult = typeof MultiplayerActionResult.Type;

/**
 * What an agent proposes and the owner carries out in the card that shows it: sharing a machine
 * it prepared, inviting someone, or, with neither, managing who is in. Holds no credential.
 */
export const SharingRequest = Schema.Struct({
  /** The environment it is about. Without one, the person picks one they run. */
  environmentId: Schema.optional(EnvironmentId),
  host: Schema.optional(
    Schema.Struct({
      url: TrimmedNonEmptyString,
      name: MemberName,
      osUser: LinuxUser,
      servicesUser: LinuxUser,
    }),
  ),
  invite: Schema.optional(
    Schema.Struct({ name: MemberName, osUser: LinuxUser, requiresApproval: Schema.Boolean }),
  ),
});
export type SharingRequest = typeof SharingRequest.Type;

export const SharedServiceOutputInput = Schema.Struct({ serviceId: TrimmedNonEmptyString });
export type SharedServiceOutputInput = typeof SharedServiceOutputInput.Type;

/** `replace` starts over from the retained output, as the first event does. */
export const SharedServiceOutput = Schema.Struct({
  replace: Schema.Boolean,
  text: Schema.String,
});
export type SharedServiceOutput = typeof SharedServiceOutput.Type;

export class MultiplayerError extends Schema.TaggedError<MultiplayerError>()("MultiplayerError", {
  detail: TrimmedNonEmptyString,
}) {
  override get message(): string {
    return this.detail;
  }
}

/** Unauthenticated: the token is the credential. */
export const JOIN_ROUTE = "/api/multiplayer/join";

export const JoinRequest = Schema.Union([
  /** Reads what the invitation is for, without using it. */
  Schema.Struct({ invitation: TrimmedNonEmptyString }),
  Schema.Struct({
    token: TrimmedNonEmptyString,
    device: Schema.String.check(Schema.isMaxLength(120)),
  }),
  /** Polls a claim that waits for the owner. */
  Schema.Struct({ claim: TrimmedNonEmptyString }),
]);
export type JoinRequest = typeof JoinRequest.Type;

export const JoinInvitation = Schema.Struct({
  status: Schema.Literal("invited"),
  environmentId: EnvironmentId,
  environment: Schema.String,
  owner: Schema.String,
  name: Schema.String,
  instructions: Schema.String,
  requiresApproval: Schema.Boolean,
});
export type JoinInvitation = typeof JoinInvitation.Type;

export const JoinResponse = Schema.Union([
  JoinInvitation,
  /** An ordinary pairing credential for the new member. */
  Schema.Struct({ status: Schema.Literal("ready"), credential: TrimmedNonEmptyString }),
  Schema.Struct({
    status: Schema.Literal("waiting"),
    claim: TrimmedNonEmptyString,
    code: TrimmedNonEmptyString,
  }),
  Schema.Struct({ status: Schema.Literal("refused"), message: TrimmedNonEmptyString }),
]);
export type JoinResponse = typeof JoinResponse.Type;
