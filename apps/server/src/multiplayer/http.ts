import { JOIN_ROUTE, JoinRequest, type JoinResponse } from "@t3tools/contracts/multiplayer";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { Multiplayer } from "./Multiplayer.ts";

const decode = Schema.decodeUnknownEffect(JoinRequest);
const respond = (body: JoinResponse, status = 200) =>
  HttpServerResponse.json(body, { status, headers: { "cache-control": "no-store" } });

/** Unauthenticated, like pairing: whoever holds an invitation has no session yet. */
export const layer = HttpRouter.add(
  "POST",
  JOIN_ROUTE,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.json.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(4096)),
      Effect.flatMap(decode),
      Effect.orElseSucceed(() => undefined),
    );
    if (body === undefined) {
      return yield* respond({ status: "refused", message: "This link is not complete." }, 400);
    }
    const multiplayer = yield* Multiplayer;
    return yield* multiplayer.join(body).pipe(
      Effect.flatMap((response) => respond(response)),
      Effect.catchTags({
        MultiplayerError: (error) => respond({ status: "refused", message: error.message }, 500),
      }),
    );
  }),
);
