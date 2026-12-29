import { COMMONS_LINK_PATH } from "@t3tools/shared/remote";
import { parseUrl } from "@t3tools/shared/url";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopWebLinks from "../../app/DesktopWebLinks.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const setReady = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.WEB_LINK_READY_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.webLinks.setReady")(function* (ready) {
    const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
    yield* webLinks.setRendererReady(ready);
  }),
});

export const readJoinRedirect = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.WEB_LINK_JOIN_REDIRECT_CHANNEL,
  payload: Schema.String,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.webLinks.readJoinRedirect")(function* (joinUrl) {
    const url = parseUrl(joinUrl);
    if (url?.protocol !== "https:" || url.pathname !== COMMONS_LINK_PATH) return null;
    return yield* Effect.callback<string | null>((resume) => {
      const request = Electron.net.request({
        url: url.origin + COMMONS_LINK_PATH,
        redirect: "manual",
        credentials: "omit",
        cache: "no-store",
      });
      const finish = (location: string | null) => {
        resume(Effect.succeed(location));
        request.abort();
      };
      request.on("redirect", (_status, _method, location) => finish(location));
      request.on("response", () => finish(null));
      request.on("error", () => finish(null));
      request.end();
      return Effect.sync(() => request.abort());
    }).pipe(Effect.timeoutOrElse({ duration: "6 seconds", orElse: () => Effect.succeed(null) }));
  }),
});
