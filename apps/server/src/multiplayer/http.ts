import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** Links from the link host arrive on `/join`. Browsers keep the fragment, which has the token. */
export const layer = HttpRouter.add(
  "GET",
  "/join",
  HttpServerResponse.redirect("/pair", { headers: { "cache-control": "no-store" } }),
);
