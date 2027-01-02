// The folder supplies data only. Nothing in it is loaded as a module or sourced by a shell.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { isAppSignInCallback } from "../../packages/shared/src/signInCallback.ts";

const defaults = NodePath.resolve(import.meta.dirname, "../../assets/foxnet/z3");
export const DIRECTORY = NodeFS.realpathSync(process.env.Z3_BRANDING_DIR ?? defaults);
export const IS_DEFAULT = DIRECTORY === NodeFS.realpathSync(defaults);
const path = (file) => NodePath.join(DIRECTORY, file);
const check = (ok, field) => {
  if (!ok) throw new Error(`${DIRECTORY}: missing or invalid ${field}`);
};
const files = NodeFS.readdirSync(DIRECTORY, { recursive: true }).sort();
const hash = NodeCrypto.createHash("sha256");
for (const file of files) {
  if (NodePath.basename(file) === ".DS_Store") continue;
  const entry = NodeFS.lstatSync(path(file));
  check(entry.isFile() || entry.isDirectory(), file);
  if (entry.isFile()) {
    const data = NodeFS.readFileSync(path(file));
    hash.update(JSON.stringify([file, data.length])).update(data);
  }
}
export const DIGEST = hash.digest("hex");
const read = (file) => {
  check(NodeFS.statSync(path(file), { throwIfNoEntry: false })?.isFile(), file);
  return NodeFS.readFileSync(path(file));
};
const json = (file) => {
  const contents = read(file);
  try {
    return JSON.parse(contents);
  } catch {
    throw new Error(`${path(file)}: invalid JSON`);
  }
};
const data = json("brand.json");
check(data && typeof data === "object", "brand.json");
export const {
  name: NAME,
  wordmark: WORDMARK = NAME,
  repository: REPOSITORY,
  appId: APP_ID,
  iosBundleId: IOS_ID = APP_ID,
  testFlightBundleId: TESTFLIGHT_ID = IOS_ID,
  linkScheme: LINK_SCHEME,
  testFlightUrl: TESTFLIGHT_URL,
  automationEmail: AUTOMATION_EMAIL,
  stores: STORES,
  features: FEATURES,
} = data;

// These values also appear in JSX, shell scripts, file names, a package name and URL regexes.
const matches = (value, pattern) => typeof value === "string" && pattern.test(value);
const reserved = JSON.parse(NodeFS.readFileSync(NodePath.join(defaults, "brand.json"), "utf8"));
const label = /^[A-Za-z0-9]+(?:[ -][A-Za-z0-9]+)*$/u;
// The sign-in takes 64 characters for a device, which is the name and "-Desktop".
check(matches(NAME, label) && NAME.length <= 56, "name");
check(matches(WORDMARK, label), "wordmark");
check(matches(REPOSITORY, /^[\w-]+\/[\w-][\w.-]*$/u), "repository (owner/repo)");
// A link scheme is also the standalone server's dot-folder in the user's home.
const reservedSchemes = new Set(
  `t3 t3nitro ssh config cache local git gnupg aws azure kube docker npm cargo rustup vscode
   codex claude gemini trash gitconfig gcloud mozilla java pki fonts profile zshrc bashrc`.split(
    /\s+/u,
  ),
);
check(
  typeof LINK_SCHEME === "string" &&
    // Otherwise no server or sign-in service would send anyone back to the app.
    isAppSignInCallback(`${LINK_SCHEME}://attest`) &&
    !LINK_SCHEME.startsWith("t3code") &&
    !reservedSchemes.has(LINK_SCHEME),
  "linkScheme",
);
for (const [key, value] of Object.entries({
  appId: APP_ID,
  iosBundleId: IOS_ID,
  testFlightBundleId: TESTFLIGHT_ID,
})) {
  check(matches(value, /^[a-zA-Z][a-zA-Z0-9-]*(?:\.[a-zA-Z][a-zA-Z0-9-]*)+$/u), key);
  check(
    IS_DEFAULT || ![reserved.appId, reserved.iosBundleId].includes(value.toLowerCase()),
    `${key} (reserved for Z3)`,
  );
}
if (!IS_DEFAULT) {
  check(LINK_SCHEME !== reserved.linkScheme, "linkScheme (reserved for Z3)");
  check(NAME.toLowerCase() !== reserved.name.toLowerCase(), "name (reserved for Z3)");
  check(WORDMARK.toLowerCase() !== reserved.wordmark, "wordmark (reserved for Z3)");
  check(REPOSITORY.toLowerCase() !== reserved.repository, "repository (reserved for Z3)");
  check(TESTFLIGHT_URL !== reserved.testFlightUrl, "testFlightUrl (reserved for Z3)");
  check(AUTOMATION_EMAIL !== reserved.automationEmail, "automationEmail (reserved for Z3)");
}
check(matches(AUTOMATION_EMAIL, /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/u), "automationEmail");
check(
  TESTFLIGHT_URL === null ||
    matches(TESTFLIGHT_URL, /^https:\/\/testflight\.apple\.com\/join\/[\w-]+$/u),
  "testFlightUrl",
);
for (const platform of ["ios", "android"]) {
  const url = STORES?.[platform];
  check(url === null || (matches(url, /^https:\/\//u) && URL.canParse(url)), `stores.${platform}`);
}
const features = ["feedback", "serverUpdates", "starPrompt", "telemetry", "triage", "wrapped"];
for (const target of ["installer", "standalone", "web", "desktop", "server", "mobile"]) {
  check(
    Array.isArray(FEATURES?.[target]) && FEATURES[target].every((key) => features.includes(key)),
    `features.${target}`,
  );
}

export const NOTICE = `${NAME} is an unofficial fork of T3 Code. It is not made, endorsed or supported by T3 Tools Inc.`;
export const ARTIFACT = NAME.replaceAll(" ", "-");
// A folder of public files, not a signed or authenticated URL. Keep its path when resolving assets.
function desktopFeed(value) {
  if (value === undefined) return null;
  const url = typeof value === "string" && URL.parse(value);
  check(
    url &&
      url.protocol === "https:" &&
      /^https:\/\/[^/]/u.test(value) &&
      !url.username &&
      !url.password &&
      !/[?#\s\\]/u.test(value),
    "desktopReleaseUrl (public HTTPS base URL)",
  );
  return url.href.replace(/\/*$/u, "/");
}

function privacyUrl(value = `https://github.com/${REPOSITORY}/blob/main/PRIVACY.md`) {
  const url = typeof value === "string" && URL.parse(value);
  check(
    url &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      // It goes into source text as it is.
      /^https:\/\/[^/][\w./?=&%#~:@+,;-]*$/u.test(value),
    "privacyUrl (public HTTPS URL)",
  );
  return value;
}

export const PRIVACY_URL = privacyUrl(data.privacyUrl);
export const DESKTOP_FEED = desktopFeed(data.desktopReleaseUrl);
export const MAC_DOWNLOAD = new URL(
  `${ARTIFACT}-arm64.dmg`,
  DESKTOP_FEED ?? `https://github.com/${REPOSITORY}/releases/latest/download/`,
).href;
export const MAC_ICON = path("app-icon.icon");
function image(file) {
  const contents = read(file);
  check(
    file.endsWith(".png")
      ? contents.length > 24 &&
          contents.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      : file.endsWith(".svg") && contents.includes("<svg"),
    file,
  );
  return path(file);
}
check(matches(data.tile, /^[\w-]+\.png$/u), "tile");
export const TILE = image(data.tile);
export const FAVICONS = Object.fromEntries(
  [16, 32, 48].map((size) => [size, image(`favicon-${size}.png`)]),
);
export const WEB_IMAGES = {
  [`${LINK_SCHEME}-mark.svg`]: image("mark.svg"),
  [`${LINK_SCHEME}-mark-small.svg`]: image("mark-small.svg"),
};
export const MOBILE_IMAGES = {
  "z3-mark-small.png": image("mark-small.png"),
  "welcome-motion/z3-mark.png": image("welcome.png"),
  "welcome-motion/light/z3-mark.png": image("welcome-light.png"),
  "splash/z3-dark.png": image("splash-dark.png"),
  "splash/z3-light.png": image("splash-light.png"),
};
const icon = json("app-icon.icon/icon.json");
check(Array.isArray(icon?.groups), "app-icon.icon/icon.json groups");
const layers = icon.groups.flatMap((group) => group.layers);
check(layers.length > 0, "app-icon.icon layers");
for (const layer of layers) {
  const file = layer?.["image-name"];
  check(matches(file, /^[\w .-]+\.(?:svg|png)$/u), "app-icon.icon layer image-name");
  image(`app-icon.icon/Assets/${file}`);
}

// Shell and Python builders query the same validated values before any build work.
if (import.meta.main) {
  const fields = {
    name: NAME,
    artifact: ARTIFACT,
    repository: REPOSITORY,
    publisher: DESKTOP_FEED ? "generic" : "github",
    notice: NOTICE,
    ios: IOS_ID,
    testflight: TESTFLIGHT_ID,
    digest: DIGEST,
    directory: DIRECTORY,
    state: IS_DEFAULT ? LINK_SCHEME : `brand-${LINK_SCHEME}`,
  };
  const field = process.argv[2];
  check(Object.hasOwn(fields, field), "config field");
  console.log(fields[field]);
}
