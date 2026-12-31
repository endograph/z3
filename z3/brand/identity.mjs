// Values used before the app starts (Expo, electron-builder), static imports, and the link
// parsers shared with unbranded development builds. Keep the original source in a Z3 build.
import {
  ARTIFACT,
  IS_DEFAULT,
  IOS_ID,
  LINK_SCHEME,
  NAME,
  REPOSITORY,
  TESTFLIGHT_URL,
  WORDMARK,
} from "./config.mjs";

const privacy = `https://github.com/${REPOSITORY}/blob/main/PRIVACY.md`;
const download = `https://github.com/${REPOSITORY}/releases/latest/download/${ARTIFACT}-arm64.dmg`;

export function brandIdentity(file, text) {
  const replace = (from, to) => {
    const next = text.replace(from, to);
    if (!IS_DEFAULT && next === text) {
      throw new Error(`${file}: expected text not found for ${from}`);
    }
    text = next;
  };
  switch (file) {
    case "apps/web/src/components/Z3Mark.tsx":
      replace(/\/z3-mark/gu, `/${LINK_SCHEME}-mark`);
      break;
    case "apps/web/src/components/multiplayer/z3App.ts":
      replace(/COMMONS_APP_NAME = "[^"]+"/u, `COMMONS_APP_NAME = "${NAME}"`);
      replace(/url: "[^"]+\.dmg"/u, `url: "${download}"`);
      replace(
        /(COMMONS_TESTFLIGHT_URL: string \| null = ).*;/u,
        `$1${JSON.stringify(TESTFLIGHT_URL)};`,
      );
      break;
    case "apps/web/src/legalLinks.ts":
    case "apps/mobile/src/features/settings/lib/legal-document-url.ts":
    case "apps/mobile-nitro/src/features/settings/AboutScreens.tsx":
      replace(/https:\/\/github\.com\/[^"]+\/blob\/main\/PRIVACY\.md/u, privacy);
      break;
    case "apps/mobile/app.config.ts":
      if (!IS_DEFAULT) {
        replace('iosBundleIdentifier: "com.t3tools.t3code"', `iosBundleIdentifier: "${IOS_ID}"`);
      }
      replace('appName: "Z3"', `appName: "${NAME}"`);
      replace('scheme: "z3"', `scheme: "${LINK_SCHEME}"`);
      break;
    case "apps/mobile/src/components/CompactBrandTitle.tsx":
    case "apps/mobile/src/features/layout/workspace/WorkspaceRootScreen.tsx":
      replace('"z3"', `"${WORDMARK}"`);
      break;
    case "apps/mobile-nitro/src/features/home/HomeScreen.tsx":
      replace('"z3  "', `"${WORDMARK}  "`);
      break;
    case "apps/mobile/src/features/connection/WelcomeRouteScreen.tsx":
    case "apps/server/src/mcp/McpClientOAuth.ts":
    case "packages/provider-copilot/src/server/sdk.ts":
      replace('"Z3"', `"${NAME}"`);
      break;
    case "apps/web/src/cloud/memberDevice.ts":
    case "apps/mobile/src/features/multiplayer/memberDevice.ts":
    case "apps/mobile-nitro/src/connection/memberDevice.ts":
      replace(/"Z3-/gu, `"${ARTIFACT}-`);
      break;
    case "apps/desktop/src/app/DesktopClerk.ts":
      // Keep the attester's wire callback inside the app.
      if (IS_DEFAULT) break;
      replace("(?:z3|t3code)", `(?:${LINK_SCHEME}|t3code)`);
      replace("replace(/^t3code:", `replace(/^(?:${LINK_SCHEME}|t3code):`);
      break;
    case "packages/shared/src/remote.ts":
    case "packages/shared/src/promptLinks.ts":
    case "packages/shared/src/destinationLinks.ts":
    case "apps/mobile/src/App.tsx":
    case "apps/mobile/src/lib/appLinking.ts":
    case "apps/mobile/src/features/connection/pairing.ts":
    case "apps/mobile/src/features/multiplayer/pairingLinks.ts":
    case "apps/mobile-nitro/src/features/settings/pairing.ts":
    case "apps/mobile-nitro/src/navigation/appLinks.ts":
    case "apps/mobile-nitro/src/navigation/rootNavigation.ts":
      replace(/\bz3(?=[":|)])/gu, LINK_SCHEME);
      break;
    case "apps/server/src/cloud/bootService.ts":
      replace('"z3-server"', `"${LINK_SCHEME}-server"`);
      replace('"Z3"', `"${NAME}"`);
      break;
    case "apps/server/src/cli/install.ts":
    case "apps/server/src/os-jank.ts":
    case "packages/ssh/src/tunnel.ts":
      replace(/\.z3/gu, `.${LINK_SCHEME}`);
      break;
    case "scripts/build-desktop-artifact.ts":
      // GitHub replaces spaces in uploaded filenames. Keep the .app display name intact.
      if (NAME !== ARTIFACT) replace(/(artifactName: `)\$\{distribution[^}]+\}/gu, `$1${ARTIFACT}`);
  }
  return text;
}
