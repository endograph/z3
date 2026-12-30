import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  PEER_LINK_GIT_HUB_CHECKOUT_ROUTE,
  PEER_LINK_GIT_HUBS_ROUTE,
  PEER_LINK_GIT_HUB_MATERIALIZE_ROUTE,
  PEER_LINK_GIT_HUB_STREAM_ROUTE,
  PeerGitProjectId,
  PeerGitHubInput,
  PeerGitMaterializeInput,
  PeerGitService,
} from "@t3tools/contracts/peerLink";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as MultiplayerStore from "../../multiplayer/MultiplayerStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { admitLink, refusal, withLinkExpiry } from "../linkAdmission.ts";
import * as CommonsGitHubs from "./CommonsGitHubs.ts";

const decodePeerGitProjectId = Schema.decodeUnknownEffect(PeerGitProjectId);
const decodePeerGitService = Schema.decodeUnknownEffect(PeerGitService);
const decodePeerGitHubInput = Schema.decodeUnknownEffect(PeerGitHubInput);
const decodePeerGitMaterializeInput = Schema.decodeUnknownEffect(PeerGitMaterializeInput);

const admitGitLink = Effect.gen(function* () {
  const admission = yield* admitLink;
  if (HttpServerResponse.isHttpServerResponse(admission)) return admission;
  if (!(yield* MultiplayerStore.MultiplayerStore).isShared())
    return refusal(403, "commons_required");
  const max = (yield* ServerSettings.ServerSettingsService).managedPolicy?.limits?.maxRuntimeMode;
  if (admission.client.access !== "full-access" || (max !== undefined && max !== "full-access")) {
    return refusal(403, "full_access_link_required");
  }
  return admission;
});

const handle = Effect.fn("GitBridge.handle")(function* (
  action: "allocate" | "materialize" | "checkout" | "stream",
) {
  const admission = yield* admitGitLink;
  if (HttpServerResponse.isHttpServerResponse(admission)) return admission;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const hubs = yield* CommonsGitHubs.CommonsGitHubs;
  const session = admission.client.sessionId;
  const response = yield* Effect.gen(function* () {
    if (action === "allocate") {
      const input = yield* request.json.pipe(Effect.flatMap(decodePeerGitHubInput));
      return HttpServerResponse.jsonUnsafe(yield* hubs.allocate(input));
    }
    const id = yield* decodePeerGitProjectId((yield* HttpRouter.params).projectId);
    if (action === "materialize") {
      const { branch } = yield* request.json.pipe(Effect.flatMap(decodePeerGitMaterializeInput));
      return HttpServerResponse.jsonUnsafe(yield* hubs.materialize(id, branch));
    }
    const query = new URLSearchParams(request.url.split("?", 2)[1]);
    if (action === "checkout") {
      const { branch } = yield* decodePeerGitMaterializeInput({ branch: query.get("branch") });
      return HttpServerResponse.jsonUnsafe(yield* hubs.checkoutStatus(id, branch));
    }
    const service = yield* decodePeerGitService(query.get("service"));
    if (request.headers.upgrade?.toLowerCase() !== "websocket")
      return refusal(400, "upgrade_required");
    delete NodeHttpServerRequest.toIncomingMessage(request).headers["sec-websocket-extensions"];
    yield* hubs.stream(id, service, session, request.upgrade);
    return HttpServerResponse.empty();
  }).pipe(
    MultiplayerStore.runAsMcpClient(session),
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(16384)),
    Effect.catchTags({
      BridgeError: (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: error.code ?? "bridge_error", message: error.message },
            { status: 409, headers: { "cache-control": "no-store" } },
          ),
        ),
    }),
    Effect.orElseSucceed(() => refusal(400, "invalid_request")),
    Effect.raceFirst(admission.revoked.pipe(Effect.as(refusal(403, "revoked")))),
  );
  return withLinkExpiry(response, admission.linkExpiresAt);
});

export const layer = Layer.mergeAll(
  HttpRouter.add("POST", PEER_LINK_GIT_HUBS_ROUTE, handle("allocate")),
  HttpRouter.add("POST", PEER_LINK_GIT_HUB_MATERIALIZE_ROUTE, handle("materialize")),
  HttpRouter.add("GET", PEER_LINK_GIT_HUB_CHECKOUT_ROUTE, handle("checkout")),
  HttpRouter.add("GET", PEER_LINK_GIT_HUB_STREAM_ROUTE, handle("stream")),
);
