import type { ClientOs } from "@t3tools/contracts/baseSchemas";
import { destinationDeepLink, type LinkDestination } from "@t3tools/shared/destinationLinks";
import { buildPairingAppLink } from "@t3tools/shared/remote";

import { browserClientOs } from "../../connection/clientMetadata";

/** The app that `buildPairingAppLink` opens for a link into a commons. */
export const COMMONS_APP_NAME = "Z3";

/** GitHub sends this on to the newest release. See z3/docs/desktop-release.md. */
export const COMMONS_MAC_DOWNLOAD = {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- product names
  label: `${COMMONS_APP_NAME} (Apple silicon)`,
  url: "https://github.com/endograph/z3/releases/latest/download/Z3-arm64.dmg",
} as const;

/** TestFlight's public link. Null while there is none: people then ask for an invitation. */
export const COMMONS_TESTFLIGHT_URL: string | null = "https://testflight.apple.com/join/4YENB7yH";

export const readClientOs = (): ClientOs =>
  browserClientOs({
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  });

/** The app is built for iPhone, iPad and Mac only. Nothing else can open its links. */
export const commonsAppLink = (pairingUrl: string, os: ClientOs): string | null =>
  os === "iOS" || os === "macOS" ? buildPairingAppLink(pairingUrl) : null;

/** The same for a plain link, which the app opens where it is already connected. */
export const destinationAppLink = (destination: LinkDestination, os: ClientOs): string | null =>
  os === "iOS" || os === "macOS" ? destinationDeepLink(destination) : null;

export const isHandheld = (os: ClientOs): boolean => os === "iOS" || os === "Android";

/**
 * Runs `then` when this page is still in front a moment after an app link was clicked. Browsers do
 * not say whether an app opened, so what follows has to be right either way. A browser's own
 * question about the app only takes the focus, so the wait starts again once that is answered.
 */
export function whenAppStaysClosed(then: () => void): void {
  const listening = new AbortController();
  const { signal } = listening;
  let timer: number | undefined;
  const pause = () => window.clearTimeout(timer);
  const wait = () => {
    pause();
    timer = window.setTimeout(() => {
      if (!document.hasFocus()) return;
      listening.abort();
      then();
    }, 2_500);
  };
  const cancel = () => {
    pause();
    listening.abort();
  };
  window.addEventListener("blur", pause, { signal });
  window.addEventListener("focus", wait, { signal });
  window.addEventListener("pagehide", cancel, { signal });
  document.addEventListener("visibilitychange", cancel, { signal });
  wait();
}
