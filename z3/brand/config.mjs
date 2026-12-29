// What makes a build Z3 instead of T3 Code. Each part can change without the others.
export const NAME = "Z3";
export const REPOSITORY = "rt2zz/z3";
export const LINK_SCHEME = "z3";
export const NOTICE =
  "Z3 is an unofficial fork of T3 Code. It is not made, endorsed or supported by T3 Tools Inc.";

/** With the dark tile: installed web apps, the Dock and the home screen. */
export const TILE = "assets/foxnet/z3/z3-ios-1024.png";
export const MAC_ICON = "assets/foxnet/z3/app-icon.icon";

/**
 * The same drawing without it: browser tabs, by size in pixels. Scaled from the layer in MAC_ICON.
 * project-icon.png beside them is the same picture, for project and thread icons. Not an SVG: the
 * phone apps fill its loops with black.
 */
export const FAVICONS = {
  16: "assets/foxnet/z3/favicon-16.png",
  32: "assets/foxnet/z3/favicon-32.png",
  48: "assets/foxnet/z3/favicon-48.png",
};

/** Where people get the phone app. Null hides rating, store links and QR codes. */
export const STORES = { ios: null, android: null };

/** Author of the commits a server makes for someone. `.invalid` never belongs to anybody. */
export const AUTOMATION_EMAIL = "noreply@z3.invalid";

/**
 * Upstream features a build keeps, of `DistributionFeature`. The others reach the T3 team
 * (feedback, triage, starPrompt), are about T3 Code itself (wrapped), or replace Z3 with it
 * (serverUpdates). `telemetry` is the settings for it, which must stay where it can be sent;
 * without it the phone app, which has no such settings, tells servers not to count it.
 */
export const FEATURES = {
  installer: [],
  web: ["telemetry"],
  desktop: ["telemetry"],
  server: ["telemetry"],
  mobile: [],
};
