import {
  MEMBER_CHALLENGE_PATH,
  MEMBER_CONFIRM_PATH,
  MEMBER_ENROLL_PATH,
  MemberChallengeRequest,
  MemberConfirmRequest,
  MemberEnrollRequest,
} from "@t3tools/contracts/multiplayer";
import { isPrivateNetworkHost, isTailnetHost } from "@t3tools/shared/hostClassification";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { checkRequestDpopProof } from "../auth/dpop.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { requestUrl } from "../requestUrl.ts";
import * as Enrollment from "./Enrollment.ts";
import { AdmissionDenied, isAdmissionDenied } from "./grants.ts";
import { memberOfSession } from "./MultiplayerStore.ts";
import { isPersonSubject } from "./threadInvites.ts";

const headers = { "cache-control": "no-store" };
const success = (value: unknown) => HttpServerResponse.json(value, { headers });
const denied = (error: unknown) =>
  HttpServerResponse.json(
    isAdmissionDenied(error) && error.required
      ? { reason: "additional_factor_required", required: error.required }
      : { reason: "invalid" },
    { status: 403, headers },
  );

export const layer = Layer.mergeAll(
  HttpRouter.add("GET", "/join", HttpServerResponse.redirect("/pair?join=1", { headers })),
  HttpRouter.add(
    "POST",
    MEMBER_CHALLENGE_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const origin = Option.map(requestUrl(request), (url) => url.origin);
      const body = yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(4096)),
        Effect.flatMap(Schema.decodeUnknownEffect(MemberChallengeRequest)),
        Effect.orElseSucceed(() => ({}) as MemberChallengeRequest),
      );
      return yield* (yield* Enrollment.Enrollment).challenge({
        ...(Option.isSome(origin) ? { origin: origin.value } : {}),
        ...body,
      });
    }).pipe(Effect.flatMap(success), Effect.catch(denied)),
  ),
  HttpRouter.add(
    "POST",
    MEMBER_ENROLL_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = Option.getOrUndefined(requestUrl(request));
      const proof =
        request.headers.dpop !== undefined ? yield* checkRequestDpopProof({ request }) : undefined;
      if (
        !proof &&
        (url?.protocol !== "http:" ||
          !(isPrivateNetworkHost(url.hostname) || isTailnetHost(url.hostname)))
      )
        return yield* new AdmissionDenied();
      const body = yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(24576)),
        Effect.flatMap(Schema.decodeUnknownEffect(MemberEnrollRequest)),
      );
      return yield* (yield* Enrollment.Enrollment).enroll(body, proof);
    }).pipe(Effect.flatMap(success), Effect.catch(denied)),
  ),
  HttpRouter.add(
    "POST",
    MEMBER_CONFIRM_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const session = yield* auth.authenticateHttpRequest(request);
      if (!isPersonSubject(session.subject)) return yield* new AdmissionDenied();
      // A browser's session is a cookie, so its page proves the key it asked with by itself.
      const jkt =
        session.proofKeyThumbprint ??
        (yield* checkRequestDpopProof({ request }).pipe(
          Effect.tap((proof) => proof.consume),
          Effect.map((proof) => proof.thumbprint),
        ));
      const body = yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(24576)),
        Effect.flatMap(Schema.decodeUnknownEffect(MemberConfirmRequest)),
      );
      yield* (yield* Enrollment.Enrollment).confirm(body, memberOfSession(session), jkt);
      return {};
    }).pipe(Effect.flatMap(success), Effect.catch(denied)),
  ),
);
