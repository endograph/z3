import { distribution } from "./distribution.ts";

const Z3_SCHEME = "z3";
/** The one app that servers and sign-in services from before other apps could sign in accept. */
export const Z3_SIGN_IN_CALLBACK = `${Z3_SCHEME}://attest`;
export const SIGN_IN_SCHEME = distribution?.linkScheme ?? Z3_SCHEME;
/** Where the browser hands a finished sign-in to this app. */
export const SIGN_IN_CALLBACK = `${SIGN_IN_SCHEME}://attest`;

/**
 * What it brings is only for the sign-in that waits for it, never for navigation. Systems open the
 * app for any spelling of its scheme, so this knows them all.
 */
export const isSignInReturn = (url: string) =>
  url.slice(0, SIGN_IN_CALLBACK.length).toLowerCase() === SIGN_IN_CALLBACK &&
  /^\/?(?:[?#]|$)/u.test(url.slice(SIGN_IN_CALLBACK.length));

/**
 * Schemes that no app of its own answers. Browsers let a website handle many of these, from
 * `registerProtocolHandler`'s list, which would make it a web address after all.
 */
const NOT_AN_APP = new Set(
  `http https ws wss file ftp ftps javascript vbscript data blob about filesystem view-source
   mailto intent content android-app resource res jar feed urn cid mid
   bitcoin ethereum payto cabal dat did doi dweb hyper ipfs ipns ssb geo im irc ircs magnet matrix mms news nntp openpgp4fpr sftp sip sips sms smsto
   ssh tel webcal webcals wtai xmpp callto
   chrome chrome-extension chrome-search chrome-untrusted devtools moz-extension safari-extension
   safari-web-extension edge brave opera vivaldi googlechrome googlechromes firefox firefox-focus
   microsoft-edge microsoft-edge-http microsoft-edge-https opera-http opera-https touch-http
   touch-https shortcuts workflow maps comgooglemaps market facetime facetime-audio smb afp nfs cifs
   vnc rdp ldap ldaps telnet gopher git svn rtsp rtmp search search-ms help hcp shell applescript
   prefs app-settings message messages photos-redirect calshow diagnostics`.split(/\s+/u),
);
/** Families that belong to an operating system or its stores. */
const SYSTEM_FAMILY = /^(?:ms|x|itms|web|ext)(?:-|$)/u;

/**
 * Whether this is exactly the return address of an installed app, `<its own scheme>://attest`. A
 * finished sign-in must never go to a website: whoever sent someone the sign-in link would get it.
 */
export function isAppSignInCallback(callback: string): boolean {
  const scheme = /^([a-z][a-z0-9-]{1,39}):\/\/attest$/u.exec(callback)?.[1];
  return scheme !== undefined && !NOT_AN_APP.has(scheme) && !SYSTEM_FAMILY.test(scheme);
}
