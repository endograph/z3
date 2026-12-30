import { distribution } from "@t3tools/shared/distribution";
import {
  releaseVersionPattern,
  serverManifestName,
  verifyServerRelease,
} from "@t3tools/shared/serverRelease";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

export class ReleaseError extends Schema.TaggedError<ReleaseError>()("Z3ReleaseError", {
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return "Could not verify the Z3 server release. Nothing was installed.";
  }
}

export const readRelease = Effect.fn("Z3Release.read")(function* (version?: string) {
  const key = distribution?.serverPublicKey;
  if (!distribution || !key || (version !== undefined && !releaseVersionPattern.test(version))) {
    return yield* new ReleaseError({});
  }
  const path = version === undefined ? "latest/download" : `download/v${version}`;
  const http = yield* HttpClient.HttpClient;
  const url = `https://github.com/${distribution.repository}/releases/${path}/${serverManifestName}`;
  const release = yield* http.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
    Effect.map((body) => verifyServerRelease(body, key)),
    Effect.timeout("30 seconds"),
    Effect.catchCause((cause) => Effect.fail(new ReleaseError({ cause }))),
  );
  if (version !== undefined && release.version !== version) return yield* new ReleaseError({});
  return release;
});
