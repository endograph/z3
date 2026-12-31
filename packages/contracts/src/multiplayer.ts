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

/** One membership in one environment. */
export const MemberId = TrimmedNonEmptyString.pipe(Schema.brand("MemberId"));
export type MemberId = typeof MemberId.Type;

/** The owner's membership in this environment. */
export const OWNER_MEMBER_ID = MemberId.make("owner");

export const MemberName = TrimmedNonEmptyString.check(Schema.isMaxLength(40));

export const MemberAlgorithm = Schema.Literals(["mldsa65", "mldsa87", "es384"]);
export type MemberAlgorithm = typeof MemberAlgorithm.Type;
export const MemberKeyId = Schema.String.check(
  Schema.isPattern(/^key:(?:mldsa65|mldsa87|es384):[A-Za-z0-9_-]{64}$/u),
);
export type MemberKeyId = typeof MemberKeyId.Type;
export const NormalizedEmail = TrimmedNonEmptyString.check(
  Schema.isMaxLength(254),
  Schema.isPattern(/^[^@\s;,]+@[^@\s;,]+$/u),
  Schema.isLowercased(),
);
export const SharedGrantState = Schema.Literals(["pending", "active", "revoked"]);
export type SharedGrantState = typeof SharedGrantState.Type;
export const SharedGrant = Schema.Struct({
  grantId: TrimmedNonEmptyString,
  memberId: MemberId,
  name: MemberName,
  state: SharedGrantState,
  inviteTokenHash: Schema.NullOr(TrimmedNonEmptyString),
  inviteExpiresAt: Schema.NullOr(IsoDateTime),
  inviteConsumedAt: Schema.NullOr(IsoDateTime),
  requireEmail: Schema.NullOr(NormalizedEmail),
  requireKey: Schema.Boolean,
  verifiedEmailIssuer: Schema.NullOr(TrimmedNonEmptyString),
  verifiedEmailSub: Schema.NullOr(TrimmedNonEmptyString),
  verifiedEmail: Schema.NullOr(NormalizedEmail),
  membershipExpiresAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  revokedAt: Schema.NullOr(IsoDateTime),
});
export type SharedGrant = typeof SharedGrant.Type;
export const SharedGrantKey = Schema.Struct({
  grantId: TrimmedNonEmptyString,
  memberId: MemberId,
  keyId: MemberKeyId,
  source: Schema.Literals(["preconfigured", "enrolled"]),
  label: Schema.NullOr(TrimmedNonEmptyString),
  addedAt: IsoDateTime,
  revokedAt: Schema.NullOr(IsoDateTime),
});
export type SharedGrantKey = typeof SharedGrantKey.Type;

export const MEMBER_CHALLENGE_PATH = "/api/auth/member/challenge";
export const MEMBER_ENROLL_PATH = "/api/auth/member/enroll";
/** Where someone who is already in confirms their email. Their session signs the request in. */
export const MEMBER_CONFIRM_PATH = "/api/auth/member/confirm";
export const MemberChallengeRequest = Schema.Struct({
  callback: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  device: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  dpopJkt: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
});
export type MemberChallengeRequest = typeof MemberChallengeRequest.Type;
export const MemberChallenge = Schema.Struct({
  challengeToken: TrimmedNonEmptyString,
  environmentId: EnvironmentId,
  nonce: TrimmedNonEmptyString,
  methods: Schema.Array(Schema.Literals(["key", "email"])),
  keyAlgorithms: Schema.Array(MemberAlgorithm),
  attesterUrl: Schema.optionalKey(TrimmedNonEmptyString),
  /** What the environment calls that service. Anyone can claim any name, so show the host with it. */
  attesterName: Schema.optionalKey(Schema.String),
  /** Environment-signed request token for the email attester, binding origin, callback, nonce and DPoP key. */
  attesterRequest: Schema.optionalKey(TrimmedNonEmptyString),
  /** People sign in at the service this commons's owner chose, through `MEMBER_SIGN_IN_START_PATH`. */
  ownSignIn: Schema.optionalKey(Schema.Boolean),
});
export type MemberChallenge = typeof MemberChallenge.Type;
export const MemberKeyProof = Schema.Struct({
  alg: MemberAlgorithm,
  spki: TrimmedNonEmptyString.check(Schema.isMaxLength(3600)),
  signature: TrimmedNonEmptyString.check(Schema.isMaxLength(6300)),
});
export type MemberKeyProof = typeof MemberKeyProof.Type;
export const MemberEnrollRequest = Schema.Struct({
  challengeToken: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  inviteToken: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  keyProof: Schema.optionalKey(MemberKeyProof),
  emailJwt: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(10000))),
});
export type MemberEnrollRequest = typeof MemberEnrollRequest.Type;
export const MemberConfirmRequest = Schema.Struct({
  challengeToken: MemberEnrollRequest.fields.challengeToken,
  emailJwt: TrimmedNonEmptyString.check(Schema.isMaxLength(10000)),
});
export type MemberConfirmRequest = typeof MemberConfirmRequest.Type;
export const MemberEnrollResponse = Schema.Struct({
  pairingCredential: TrimmedNonEmptyString,
  memberId: MemberId,
  memberName: MemberName,
  /** The thread an invitation to a single thread is for. */
  threadId: Schema.optionalKey(ThreadId),
});
export type MemberEnrollResponse = typeof MemberEnrollResponse.Type;

/** Starts a sign-in at the commons's own service. Needs a DPoP proof, and so does finishing it. */
export const MEMBER_SIGN_IN_START_PATH = "/api/auth/member/sign-in/start";
/** Answers with a `MemberEnrollResponse`, whose credential only the same key redeems. */
export const MEMBER_SIGN_IN_FINISH_PATH = "/api/auth/member/sign-in/finish";
/** Where that service sends people back to: the redirect address to register there. */
export const COMMONS_SIGN_IN_PATH = "/sign-in";
export const MemberSignInStartRequest = Schema.Struct({
  /**
   * Where the browser goes in the end, with `code` or `error` and `state` in the fragment: an app's
   * own `<scheme>://attest`, or `/pair` at the commons's public address. Nothing else is accepted.
   */
  callback: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export type MemberSignInStartRequest = typeof MemberSignInStartRequest.Type;
export const MemberSignInStart = Schema.Struct({
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(8192)),
  /**
   * Comes back beside the code, and tells which attempt it belongs to. With them comes `key`, the
   * thumbprint of the key that started it: an app must drop a return with any key but its own.
   */
  state: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
});
export type MemberSignInStart = typeof MemberSignInStart.Type;
export const MemberSignInFinishRequest = Schema.Struct({
  code: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  state: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
});
export type MemberSignInFinishRequest = typeof MemberSignInFinishRequest.Type;
export const MemberSignInRefusalReason = Schema.Literals([
  /** The account is known, but nobody here was invited with its email. */
  "not_invited",
  "email_missing",
  "email_unverified",
  /** It took too long, was already used, or the service says that the sign-in is over. */
  "expired",
  /** The service did not answer, or not as it should. The server's log says what was wrong. */
  "unavailable",
  /** The return address is neither an app's nor the public address, where alone browsers sign in. */
  "wrong_address",
  "invalid",
]);
export type MemberSignInRefusalReason = typeof MemberSignInRefusalReason.Type;
/** What both routes answer with status 403. */
export const MemberSignInRefusal = Schema.Struct({ reason: MemberSignInRefusalReason });
export type MemberSignInRefusal = typeof MemberSignInRefusal.Type;
export const MemberFactorRequired = Schema.Struct({
  reason: Schema.Literal("additional_factor_required"),
  required: Schema.Literals(["email", "key"]),
});

export const Member = Schema.Struct({
  id: MemberId,
  name: MemberName,
  /** A removed member stays listed so their messages keep a name. */
  removed: Schema.Boolean,
  /** None for someone who has not used their link yet. */
  devices: NonNegativeInt,
  removableKeys: Schema.optionalKey(Schema.Array(MemberKeyId)),
  /** What they sign in with, while that still lets them in. Only for the environment's owner. */
  email: Schema.optionalKey(NormalizedEmail),
});
export type Member = typeof Member.Type;

/** Whose thread it is. */
export const MemberThread = Schema.Struct({ threadId: ThreadId, memberId: MemberId });
export type MemberThread = typeof MemberThread.Type;

/** What a link from someone's own environment may do here. */
export const MemberLinkAccess = AuthMcpClientAccess;
export type MemberLinkAccess = typeof MemberLinkAccess.Type;

/** A live link from one of the caller's own environments. Its agents work here as the caller. */
export const MemberLink = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  access: MemberLinkAccess,
  enrollDevices: Schema.optionalKey(Schema.Boolean),
  /** The linking side lists the same one for its link. */
  sessionId: AuthSessionId,
});
export type MemberLink = typeof MemberLink.Type;

/** An outside app the owner let into a commons as itself. It is nobody here and starts no work. */
export const CommonsApp = Schema.Struct({
  sessionId: AuthSessionId,
  name: Schema.String,
  /** It may leave comments in threads too, beyond reading them. */
  canComment: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  connectedAt: IsoDateTime,
});
export type CommonsApp = typeof CommonsApp.Type;

export const ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH = 8_000;
const EnvironmentInstructions = Schema.String.check(
  Schema.isMaxLength(ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH),
);

export const ENVIRONMENT_PURPOSE_MAX_LENGTH = 1_000;

/** Someone who joined, and whose email this commons's sign-in service is not vouching for. */
export const UnconfirmedPerson = Schema.Struct({
  /** A member, or someone invited to single threads. */
  id: MemberId,
  name: Schema.String,
  /**
   * `due` has to confirm by `until`. `held` missed that, and `refused` left the service's list:
   * both have no access.
   */
  state: Schema.Literals(["due", "held", "refused"]),
  until: Schema.optionalKey(IsoDateTime),
});
export type UnconfirmedPerson = typeof UnconfirmedPerson.Type;

/** Whether everyone but the owner needs an email that the commons's sign-in service lists. */
export const EmailRule = Schema.Struct({
  required: Schema.Boolean,
  /** When the caller loses access unless they confirm their email. */
  confirmBy: Schema.optionalKey(IsoDateTime),
  /** Only for the owner. While the rule is off, everyone it would ask to confirm. */
  unconfirmed: Schema.optionalKey(ForwardCompatibleArray(UnconfirmedPerson)),
});
export type EmailRule = typeof EmailRule.Type;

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
  /**
   * What this commons is for, in its owner's words. Agents here are not told it. Absent on servers
   * that cannot keep one, so that apps offer no field there.
   */
  purpose: Schema.optionalKey(Schema.String),
  /** Absent on servers without the setting, in a personal environment, and with `ownSignIn`. */
  emailRule: Schema.optionalKey(EmailRule),
  /** Only the caller's own. */
  devices: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        sessionId: AuthSessionId,
        label: Schema.String,
        current: Schema.Boolean,
        connected: Schema.Boolean,
        lastSeen: IsoDateTime,
      }),
    ),
  ),
  links: ForwardCompatibleArray(MemberLink).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** Everyone here may see which outside apps read along. */
  apps: ForwardCompatibleArray(CommonsApp).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});

export const ThreadWatch = Schema.Struct({ threadId: ThreadId, seen: NonNegativeInt });
export type ThreadWatch = typeof ThreadWatch.Type;

export const ThreadWatchAction = Schema.Struct({
  type: Schema.Literal("thread.watch"),
  threadId: ThreadId,
  action: Schema.Literals(["watch", "read", "unwatch"]),
  through: NonNegativeInt,
});
export type ThreadWatchAction = typeof ThreadWatchAction.Type;

/**
 * One way into a single thread for someone who is no member: a person who signs in with the email
 * the owner gave, or a link that lets in the first browser to open it.
 */
export const ThreadAccessEntry = Schema.Struct({
  /** What `thread.access.link` and `thread.access.remove` take. */
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  threadTitle: Schema.String,
  kind: Schema.Literals(["invited", "link"]),
  /** The name the owner gave a person, or a link's label such as `anon1`. */
  name: TrimmedNonEmptyString,
  /** Only for the environment's owner. */
  email: Schema.optionalKey(NormalizedEmail),
  /** The member of this commons with the same email, so that nobody counts twice. */
  memberId: Schema.optionalKey(MemberId),
  /** What whoever opened a link typed as their name. Nobody checked it. */
  unverifiedName: Schema.optionalKey(TrimmedNonEmptyString),
  opened: Schema.Boolean,
  createdAt: IsoDateTime,
  /** Null for a person, who stays until removed. */
  expiresAt: Schema.NullOr(IsoDateTime),
});
export type ThreadAccessEntry = typeof ThreadAccessEntry.Type;

/** Someone the owner invited by email before, in either way. */
export const ThreadInviteContact = Schema.Struct({ name: MemberName, email: NormalizedEmail });
export type ThreadInviteContact = typeof ThreadInviteContact.Type;

export const MultiplayerEvent = ForwardCompatibleUnion(
  [
    Schema.Struct({
      type: Schema.Literal("snapshot"),
      people: People,
      threads: Schema.Array(MemberThread),
      /** Only this session's member. Absent on servers without watch sync. */
      watches: Schema.optionalKey(Schema.Array(ThreadWatch)),
    }),
    Schema.Struct({
      type: Schema.Literal("watch"),
      threadId: ThreadId,
      seen: Schema.NullOr(NonNegativeInt),
    }),
    Schema.Struct({ type: Schema.Literal("people"), people: People }),
    Schema.Struct({ type: Schema.Literal("thread"), thread: MemberThread }),
    /** The whole list, on subscribing and after every change. */
    Schema.Struct({
      type: Schema.Literal("access"),
      entries: ForwardCompatibleArray(ThreadAccessEntry),
      /** Empty for anyone but the owner. */
      contacts: Schema.Array(ThreadInviteContact),
      /** Whether this session may let people in. */
      canShare: Schema.Boolean,
      /** Whether the environment can check an email at all. */
      canInvite: Schema.Boolean,
      emailOriginMissing: Schema.optionalKey(Schema.Boolean),
    }),
    /** This session was invited to these threads and has nothing else here. */
    Schema.Struct({ type: Schema.Literal("invited"), threadIds: Schema.Array(ThreadId) }),
  ],
  "type",
);
export type MultiplayerEvent = typeof MultiplayerEvent.Type;
export type MultiplayerPeople = typeof People.Type;

/** Actions that decide who else can open a thread. Only the owner may, as with guest links. */
export const THREAD_ACCESS_ACTIONS = [
  "thread.invite",
  "thread.link.create",
  "thread.access.link",
  "thread.access.remove",
] as const;

export const MultiplayerAction = Schema.Union([
  ThreadWatchAction,
  /** What the owner is called here. */
  Schema.Struct({ type: Schema.Literal("name.set"), name: MemberName }),
  Schema.Struct({ type: Schema.Literal("instructions.set"), text: EnvironmentInstructions }),
  Schema.Struct({
    type: Schema.Literal("purpose.set"),
    text: Schema.String.check(Schema.isMaxLength(ENVIRONMENT_PURPOSE_MAX_LENGTH)),
  }),
  /** Whether everyone but the owner needs an email that the sign-in service lists. */
  Schema.Struct({ type: Schema.Literal("email.require"), required: Schema.Boolean }),
  /** Adds a person and answers with the link that pairs their first device. */
  Schema.Struct({ type: Schema.Literal("member.add"), name: MemberName }),
  Schema.Struct({
    type: Schema.Literal("member.invite"),
    name: MemberName,
    email: Schema.NullOr(NormalizedEmail),
    keys: Schema.Array(MemberKeyId).check(Schema.isMaxLength(32)),
    link: Schema.Boolean,
    membershipExpiresAt: Schema.optionalKey(IsoDateTime),
  }),
  /** Links another device to `memberId`; without one, to the caller. */
  Schema.Struct({ type: Schema.Literal("device.revoke"), sessionId: AuthSessionId }),
  Schema.Struct({ type: Schema.Literal("link.revoke"), sessionId: AuthSessionId }),
  Schema.Struct({ type: Schema.Literal("app.disconnect"), sessionId: AuthSessionId }),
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
    enrollDevices: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("member.key.remove"),
    memberId: MemberId,
    keyId: MemberKeyId,
  }),
  Schema.Struct({ type: Schema.Literal("member.remove"), memberId: MemberId }),
  /**
   * Gives the caller a thread of their own in this one's checkout, and has the two follow each
   * other. One they already have there is opened instead.
   */
  Schema.Struct({ type: Schema.Literal("thread.join"), threadId: ThreadId }),
  /**
   * Lets the person with this email watch the thread, until removed. Answers with the `token` of
   * their link, which works on each of their devices; asking again answers with the same one.
   */
  Schema.Struct({
    type: Schema.Literal("thread.invite"),
    threadId: ThreadId,
    name: MemberName,
    email: NormalizedEmail,
  }),
  /** One more link for a single browser. Answers with its `url`. */
  Schema.Struct({ type: Schema.Literal("thread.link.create"), threadId: ThreadId }),
  /** The link of an entry again: a person's `token`, or the `url` of a link nobody opened yet. */
  Schema.Struct({ type: Schema.Literal("thread.access.link"), id: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("thread.access.remove"), id: TrimmedNonEmptyString }),
]);
export type MultiplayerAction = typeof MultiplayerAction.Type;

export const MultiplayerActionResult = Schema.Struct({
  /** One-time pairing token of a new person's or device's link, or a code to link with. */
  token: Schema.optional(TrimmedNonEmptyString),
  expiresAt: Schema.optional(IsoDateTime),
  threadId: Schema.optional(ThreadId),
  url: Schema.optional(TrimmedNonEmptyString),
});
export type MultiplayerActionResult = typeof MultiplayerActionResult.Type;

export class MultiplayerError extends Schema.TaggedError<MultiplayerError>()("MultiplayerError", {
  detail: TrimmedNonEmptyString,
}) {
  override get message(): string {
    return this.detail;
  }
}
