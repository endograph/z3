import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerSettings from "../serverSettings.ts";

/** How soon an open stream ends after its link is revoked here. */
const ACCESS_RECHECK_INTERVAL = Duration.seconds(30);
const NO_STORE = { "cache-control": "no-store" };

/** The link is fine, but its person has to sign in to this commons again. */
export const SIGN_IN_REQUIRED = "commons_sign_in_required";
export const isSignInRequired = (
  error: EnvironmentAuth.ServerAuthCredentialError | EnvironmentAuth.ServerAuthInternalError,
) =>
  EnvironmentAuth.isServerAuthCredentialError(error) &&
  EnvironmentAuth.serverAuthCredentialFailureReason(error) === SIGN_IN_REQUIRED;
/** What the linked side says then. */
export const signInAgain = (label: string) =>
  `Sign in to ${label} again, on any of your devices. This link then works again by itself.`;

export const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/**
 * Admits a peer link's session, as `/mcp` does: no browser origin, the link's own bearer, and no
 * managed policy turning links off here. Callers enforce any stricter access ceiling (such as
 * full-access for Git bridge routes).
 */
export const admitLink = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  // Verifying renews the link's session, as each `/mcp` call does.
  const client = yield* Effect.result(auth.authenticateMcpClient(request));
  if (Result.isFailure(client)) {
    return refusal(401, isSignInRequired(client.failure) ? SIGN_IN_REQUIRED : "unauthorized");
  }
  if (!client.success.peerLink) return refusal(403, "not_a_link_session");
  if (settings.managedPolicy?.limits?.linkedEnvironments === false) {
    return refusal(403, "linked_environments_off");
  }
  const sessions = yield* SessionStore.SessionStore;
  return {
    client: client.success,
    linkExpiresAt: client.success.linkExpiresAt,
    /** Completes once the link's session no longer admits it. */
    revoked: auth.authenticateMcpClient(request).pipe(
      Effect.option,
      Effect.repeat({
        schedule: Schedule.spaced(ACCESS_RECHECK_INTERVAL),
        until: (current) => current._tag === "None",
      }),
      Effect.raceFirst(
        sessions.awaitInvalidation(client.success.sessionId).pipe(
          Effect.catch(() => Effect.never),
          Effect.as(undefined),
        ),
      ),
    ),
  };
});

export const withLinkExpiry = (
  response: HttpServerResponse.HttpServerResponse,
  linkExpiresAt: DateTime.Utc | undefined,
) =>
  linkExpiresAt === undefined
    ? response
    : HttpServerResponse.setHeader(
        response,
        McpInvocationContext.LINK_EXPIRES_AT_HEADER,
        DateTime.formatIso(linkExpiresAt),
      );
