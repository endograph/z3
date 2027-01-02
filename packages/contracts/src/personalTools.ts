import * as Schema from "effect/Schema";

import { McpServerName } from "./agentTools.ts";
import { EnvironmentId, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A member's own project MCP servers, used from their threads in a commons. The member's server
 * opens the stream over its link and runs each call itself; only tool lists, arguments and results
 * cross. Never an address, header or token.
 */
export const PERSONAL_TOOLS_STREAM_ROUTE = "/api/links/personal-tools";
export const PERSONAL_TOOLS_REPLY_ROUTE = `${PERSONAL_TOOLS_STREAM_ROUTE}/reply`;

const CallId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

export const PersonalToolsProject = Schema.Struct({
  id: ProjectId,
  title: Schema.String,
  /** Which repository and folder the project is, as `projectRepository` names it. */
  repository: Schema.NullOr(TrimmedNonEmptyString),
});
export type PersonalToolsProject = typeof PersonalToolsProject.Type;

export const PersonalToolsRequest = Schema.Union([
  /** Every page at once. */
  Schema.Struct({ method: Schema.Literal("tools/list") }),
  Schema.Struct({
    method: Schema.Literal("tools/call"),
    name: Schema.String.check(Schema.isMaxLength(256)),
    arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  }),
]);
export type PersonalToolsRequest = typeof PersonalToolsRequest.Type;

export const PersonalToolsCall = Schema.Struct({
  id: CallId,
  projectId: ProjectId,
  server: McpServerName,
  threadId: ThreadId,
  request: PersonalToolsRequest,
});
export type PersonalToolsCall = typeof PersonalToolsCall.Type;

/** What the commons sends. */
export const PersonalToolsEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("projects"),
    /** Names this stream in replies. */
    connection: CallId,
    projects: Schema.Array(PersonalToolsProject),
  }),
  Schema.Struct({ type: Schema.Literal("call"), call: PersonalToolsCall }),
  Schema.Struct({ type: Schema.Literal("cancel"), id: CallId }),
]);
export type PersonalToolsEvent = typeof PersonalToolsEvent.Type;

export const PersonalToolsOffer = Schema.Struct({
  projectId: ProjectId,
  servers: Schema.Array(McpServerName),
});
export type PersonalToolsOffer = typeof PersonalToolsOffer.Type;

export const PersonalToolsOutcome = Schema.Union([
  Schema.Struct({ type: Schema.Literal("result"), result: Schema.Json }),
  Schema.Struct({ type: Schema.Literal("error"), code: Schema.Int, message: Schema.String }),
]);
export type PersonalToolsOutcome = typeof PersonalToolsOutcome.Type;

/** What the member's server answers. An offer replaces the one before. */
export const PersonalToolsReply = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("offer"),
    connection: CallId,
    /** Changes with anything behind the offers, so tool lists from before are not used again. */
    version: CallId,
    offers: Schema.Array(PersonalToolsOffer),
  }),
  Schema.Struct({
    type: Schema.Literal("answer"),
    connection: CallId,
    id: CallId,
    outcome: PersonalToolsOutcome,
  }),
]);
export type PersonalToolsReply = typeof PersonalToolsReply.Type;

export class PersonalToolsError extends Schema.TaggedError<PersonalToolsError>()(
  "PersonalToolsError",
  { message: Schema.String },
) {}

export const PersonalToolsMatchesInput = Schema.Struct({ projectId: ProjectId });

/** Where a project's servers go in one linked commons. */
export const PersonalToolsMatch = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  connected: Schema.Boolean,
  projects: Schema.Array(PersonalToolsProject),
  /** The commons project this one matches now, if any. */
  linkedProjectId: Schema.NullOr(ProjectId),
  /** The person picked it, "none" included. Otherwise the same repository decides. */
  chosen: Schema.Boolean,
});
export type PersonalToolsMatch = typeof PersonalToolsMatch.Type;

export const PersonalToolsMatches = Schema.Struct({
  commons: Schema.Array(PersonalToolsMatch),
  /** The project's servers that work there, with the rest left out. */
  servers: Schema.Array(McpServerName),
});
export type PersonalToolsMatches = typeof PersonalToolsMatches.Type;

export const PersonalToolsMatchInput = Schema.Struct({
  projectId: ProjectId,
  environmentId: EnvironmentId,
  /** Null matches nothing there. Absent goes back to matching by repository. */
  linkedProjectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
});
export type PersonalToolsMatchInput = typeof PersonalToolsMatchInput.Type;
