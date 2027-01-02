// What makes a build Z3 instead of T3 Code. Each part can change without the others.
export const NAME = "Z3";
export const REPOSITORY = "endograph/z3";
export const LINK_SCHEME = "z3";
export const NOTICE =
  "Z3 is an unofficial fork of T3 Code. It is not made, endorsed or supported by T3 Tools Inc.";

/** With the dark tile: installed web apps, the Dock and the home screen. */
export const TILE = "assets/foxnet/z3/z3-ios-1024.png";
export const MAC_ICON = "assets/foxnet/z3/app-icon.icon";

/**
 * The same drawing without it: browser tabs, by size in pixels. Scaled from the layer in MAC_ICON.
 * icon.png beside them has a tighter glow, for project and thread icons. Not an SVG: the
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
 * (feedback, triage, starPrompt) or are about T3 Code itself (wrapped). serverUpdates enables stock
 * installation paths. Z3 gates its own updater on the server release key. Keep telemetry settings wherever data can be sent.
 * The phone app has no such settings and tells servers to exclude it from telemetry.
 */
export const FEATURES = {
  installer: [],
  standalone: [],
  web: ["telemetry"],
  desktop: ["telemetry"],
  server: ["telemetry"],
  mobile: [],
};
